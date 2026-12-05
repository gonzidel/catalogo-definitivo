# 78 — Caja: pedido local cobrado sin promos 2x — 2026-12-04

**Clasificación:** TÉCNICA VERIFICADA (consultas SELECT a fyl-core el 2026-12-04 + tests). Código en la rama `fix/caja-local-promos` (sin publicar). No se aplicó SQL de producción.
**Relacionado:** [[18-AUDITORIA-MODULO-PUBLIC-SALES]], [[17-AUDITORIA-MODULO-ORDERS]], [[60-LOCAL-ORDER-ATOMIC-CLOSE-FYLA10223-2026-09-04]], `docs/08_RETIRO_LOCAL.md`, `supabase/canonical/377_order_total_promo_aware.sql`.

## Síntoma

Un pedido con promo 2x$24.000 que pasó de Pedidos a Retiro se cobró/imprimió sin la promo.

## Causa (dos caminos de cobro distintos)

| Camino | Qué hace | ¿Aplica promos? |
|---|---|---|
| Retiro NJ (`nj/lib/orders/retiro-finalize-sale.ts`, c7cbac9) | Cobra pedidos movidos con "Local" (`notes.kanban_scope`) | Sí |
| **Caja legacy** (`admin/public-sales.js`, modal "Editar pedido" de un pedido local) | Cobra pedidos enviados con "Enviar al local" (`rpc_send_order_to_local` → `local_orders`) | **No** |

En la caja legacy el total sale de `rpc_update_local_order` (suma `cantidad × price_snapshot` + notas, sin promos) y al finalizar se mandaba a `rpc_create_public_sale` cada unidad a precio de lista. El pedido web sí traía el descuento (trigger de la 377), así que el cliente pagaba más que lo acordado.

## Evidencia en producción (solo lectura)

| Pedido local | Cliente | Total web | Cobrado en caja | Con promo (regla 377) | Diferencia |
|---|---|---|---|---|---|
| LOC00872 (#fylA13856, 2026-12-02) | Gustavo Vargas | 103.000 (desactualizado, ver abajo) | 107.000 | 99.000 | **8.000 de más** |
| LOC00873 (#fylA13967, 2026-12-03) | Gomez Karina Rosana | 396.500 | 408.500 | 396.500 | **12.000 de más** |
| LOC00874 (#fylA13957, 2026-12-03) | Gomez Maria | 61.300 | 64.500 | 64.500 | 0 (los 3.200 son un extra cargado en caja) |
| LOC00871 (pedido A59368, pendiente) | — | 237.900 | sin cobrar (pendiente) | 237.900 | Si se finalizaba en caja se cobraba 243.900 |
| LOC00875 / LOC00876 (hoy) | — | sin promo | — | — | 0 |

- Ninguna de esas ventas tiene líneas "N oferta 2x…" (sí las tiene una venta nueva en caja).
- El pedido web A59571 (LOC00872) guarda `total_amount = 103.000` pero `fn_order_promo_discount` da 8.000 (→ 99.000): total almacenado desactualizado. Deuda aparte, no se tocó.
- La migración 334 (`public_sales.local_order_id`) **no está aplicada** en producción (la columna no existe).

## Fix (rama `fix/caja-local-promos`)

- `admin/orders-domain.js`: `computeLocalOrderPromoPricing(items, promos)`, función pura con la regla de Retiro NJ/venta nueva: pares completos por promo, el sobrante paga lista, una unidad solo entra si se cargó (día AR del `order_items.created_at` del pedido web de origen) con la promo vigente, cada unidad en una sola promo, devoluciones/extras no participan, y una promo que no baja el precio de lista no se aplica. Tests en `test/local-order-promo-pricing.test.mjs` (`npm run test:orders-domain`).
- `admin/public-sales.js` (modal "Editar pedido"):
  - al abrir lee `local_orders.source_order_id`, las fechas de carga y las promos activas (`promotions`/`promotion_items`);
  - el total del modal descuenta promos (fila "Descuento promo") y el % de extras se calcula sobre el subtotal ya descontado;
  - **Guardar** y **Finalizar** corrigen `local_orders.total_amount` con el total con promo (el RPC lo recalcula sin promo);
  - **Finalizar** manda las unidades absorbidas a precio 0 y una línea sintética "N oferta(s) 2x$X" por promo, con `p_total_amount` con promo → el ticket muestra la oferta igual que una venta nueva;
  - si no se pueden consultar las promos, aborta: nunca cobra en silencio sin promo.
- Validado contra los datos reales de arriba: la función da 6.000 / 8.000 / 12.000 / 0, igual que `fn_order_promo_discount` en el servidor.

## No incluido (decisiones)

- **Sin migración SQL**: el total se corrige desde el cliente. Endurecer `rpc_update_local_order` para que recalcule con promos (reutilizando `fn_order_promo_discount` de la 377 sobre `local_order_items`) queda como mejora opcional; requiere autorización y plan de rollback antes de tocar producción.
- Criterio de unidades en pares con precios distintos: la caja/Retiro cubren primero las unidades en orden y el sobrante paga su precio; la 377 usa precio promedio. Coinciden con precios iguales (el caso real); difieren apenas con precios mezclados.
- Los previews de `OrderEditModal`/`OrderCreateModal` en NJ y el reparto de `created_at` al dividir filas siguen igual.

## Pendiente humano

- Decidir con Gustavo Vargas (8.000) y Gomez Karina Rosana (12.000) si se les devuelve la diferencia. No se modificó ninguna venta.
- Publicar el admin (Firebase) desde un worktree limpio que contenga `origin/nj-main`, con smoke y autorización.

## Verificación

`npm run test:orders-domain` (14 tests OK); `node --check` de `admin/public-sales.js`; contraste con producción solo lectura.
