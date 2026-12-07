# 78 — Carrito: precio vigente y aviso de cambio (2026-12-07)

**Clasificación:** auditoría = TÉCNICA VERIFICADA en código (2026-12-07). Implementación = trabajo local en la rama `fix/carrito-precio-vigente` (worktree `E:\PROYECTOS\fyl-carrito-precio-vigente`), **sin commit en `nj-main`, sin SQL aplicado en producción y sin deploy** hasta que se registre lo contrario en `docs/15_PRODUCCION_NJ_ACTUAL.md`.

## Problema

Una clienta agrega al carrito un producto en oferta. La oferta termina (por ejemplo, una "oferta del día") y el carrito sigue mostrando el precio de oferta, con la 🔥, indefinidamente. Recién al "Hacer pedido" el servidor cobra el precio vigente, sin avisar.

## Causa raíz (evidencia)

- `price_snapshot` e `is_offer` se copian **una sola vez** al agregar (`PdpInteractive`, `AddToCartButton`) y viven en `localStorage` (`fyl-nj-cart`) y en `cart_items.price_snapshot`.
- `loadCartFromSupabase` / `mergeHydratedCartItems` traen el snapshot guardado; nunca consultan el precio vigente.
- `is_offer` **no existe en la base**: solo en `localStorage`. En otro dispositivo el precio de oferta aparece sin 🔥; con la oferta vencida la 🔥 queda pegada.
- Total, promos 2x (`promo-groups.ts`), hoja de confirmación y barra flotante usan `price_snapshot`.
- `rpc_checkout_cart` (migración 335) cobra `get_effective_price(variant_id)`, pero solo emite `RAISE NOTICE` si difiere del snapshot: la clienta no se entera.
- Pasa también al revés (oferta que empieza después de agregar) y con cambios de precio de lista.

## Qué cambia

**Base (SQL 422, solo lectura).** El número pasó de 421 a 422 porque `origin/nj-main` ya usa 421 para el módulo de talles (`421_fit_module_talles_calces`). `public.fn_effective_price_batch(uuid[])` → `variant_id, list_price, effective_price, is_offer`. Es un envoltorio de `get_effective_price`, la **misma autoridad** que el checkout, para que precio avisado = precio cobrado. `security invoker` (como `fn_sellable_stock_batch`), máx 500 ids, `GRANT` solo a `authenticated` y `service_role`. Archivos: `supabase/canonical/422_fn_effective_price_batch.sql`, `422_ROLLBACK_…`, `422_…_tests.sql`.

**NJ:**
- `nj/lib/cart/cart-price-changes.ts` (puro): `diffCartPrices`, `applyFreshPrices`, `reconcileOfferFlags`, `describePriceChange`. Tolerancia 0,5 peso. Test: `cart-price-changes.test.ts`.
- `nj/lib/cart/effective-prices.ts` + `nj/hooks/useEffectivePrices.ts` (SWR, revalida al volver a la pestaña).
- `nj/components/cart/PriceChangeSheet.tsx`: hoja inferior con "de $A a $B" por producto, motivo (terminó la oferta / ahora está en oferta / subió / bajó) y **Aceptar**. Reutiliza las clases `cart-confirm-sheet`; sin CSS nuevo.
- `CartTab.tsx`: al entrar al carrito (y al volver a la pestaña) compara; si hay cambios muestra la hoja. "Ver carrito" la cierra sin aceptar y queda un banner "Revisar precios →". **"Hacer pedido" revalida precios y no avanza mientras haya cambios sin aceptar.** Si no se pueden verificar los precios, no avanza (igual que el stock).
- Aceptar actualiza `price_snapshot` e `is_offer`; total y promos 2x se recalculan solos. Sin cambio de precio, solo se corrige la 🔥 (`reconcileOfferFlags`).

## Decisiones de negocio (confirmadas por el responsable, 2026-12-07)

- El aviso aplica a subas y bajas de precio.
- La clienta debe aceptar los precios nuevos antes de hacer el pedido.
- No se tocan reglas de stock, mínimos, promos ni idempotencia.

## Idempotencia

`buildCartFingerprint` incluye el precio, pero `resolveCheckoutOperation` reutiliza el `operation_id` de una operación `pending` sin recalcular el fingerprint: actualizar precios no genera un segundo checkout. Después de `completed`/`failed` un fingerprint nuevo inicia una operación nueva (comportamiento esperado).

## Verificación local

- `tsc --noEmit` limpio; `npx tsx --test lib/cart/*.test.ts`: 25/25.
- `npx tsx --test` completo: 316/320; las 4 fallas son `lib/reconciliation/*.selftest.ts` (scripts sueltos, no tests de `node:test`), ajenas a este cambio.
- Pendiente: probar en navegador (carrito con oferta vencida) tras aplicar el SQL.

## Riesgos y deuda

- **Zona horaria sin verificar:** `get_effective_price` y la vista del catálogo usan `current_date` de la sesión de la base. Si es UTC, una oferta termina a las 21:00 ART de su `end_date`. Verificar con `422_fn_effective_price_batch_tests.sql` (sección 5, solo SELECT). El aviso y el cobro coinciden igual, porque comparten función.
- La barra flotante del carrito (`CartFloatingBar`, `selectCartTotal`) en el catálogo sigue mostrando el snapshot hasta que la clienta entra al carrito. Pendiente.
- Si el SQL 422 no está aplicado, `fn_effective_price_batch` falla y "Hacer pedido" queda bloqueado con "No pudimos verificar los precios": **aplicar el SQL antes de publicar el frontend.**
- El nuevo `price_snapshot` aceptado llega a `cart_items` en el próximo sync (checkout); el servidor no lo usa como autoridad.

## Rollback

- Frontend: promover el deploy anterior (ver `docs/15_PRODUCCION_NJ_ACTUAL.md`).
- SQL: `supabase/canonical/422_ROLLBACK_fn_effective_price_batch.sql` (`DROP FUNCTION`). Nada depende de la función en la base.
