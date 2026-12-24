# Total de pedido redondeado hacia abajo a la decena — 2026-12-24

**Clasificación:** NEGOCIO CONFIRMADO (2026-12-24). El SQL `429` **está aplicado** en fyl-core el 2026-12-24. El admin de `app.fylmoda.com.ar` se publicó el 2026-12-24 (`c22661c`). NJ **no** está publicado. `/orders` de NJ sigue mostrando el total guardado hasta publicar ese frontend.

## Pedido que lo disparó

A60451, Belen Deverana, cerrado. `orders.total_amount` = 86642.86. En `/orders` `formatPriceAr` lo mostraba como $86.643 porque redondea al peso más cercano.

El dueño pidió que el total no lleve decimales, que sea un número redondo y que siempre se redondee hacia abajo. Ejemplo: 48857 → 48850.

## Qué cambia

- `fn_order_canonical_total` deja de devolver `round(..., 2)` y pasa el resultado por `fn_order_floor_ten`.
- El trigger que ya recalcula `active` / `closing_soon` / `closed` / `sent` guarda ese total en la próxima escritura.
- En NJ, `/orders`, el dashboard de la clienta y los avisos de cierre muestran el total con el mismo piso.
- `computeOrderTotalFromItems` también baja a la decena, así el alta y la edición no escriben un total con pesos sueltos.

Al aplicar la función no se reescribieron pedidos. El 2026-12-24, con OK del dueño para redondear, se reescribió solo A60451: el trigger dejó `total_amount` en 86640. El pedido siguió cerrado y Pagado. Ese monto todavía incluía el doble descuento de promo. Tras aplicar `430`, el dueño pidió dejar el pedido bien. El 2026-12-24 se reescribió A60451 a 111000. Después, con OK para corregir los cerrados con el mismo desfasaje, se reescribieron A60510 de 199300 a 207300 y A60607 de 221800 a 293800. Siguió cerrado y Pagado, con 9 ítems picked y 7 cancelled. Descuento canónico 24500.

El mismo día el dueño pidió corregir todos los pedidos con ese descuento restado de más, y avisó que había eliminado la oferta extra. Quedó activa solo `3a4a995d` (2x $24.000). Se reescribieron 57 pedidos cuyo total guardado era el canónico menos el descuento vigente: 7 abiertos (`A60461`, `A60526`, `A60561`, `A60586`, `A60623`, `A60320`, `A60348`) y 50 enviados. Quedó 0 con ese patrón. Los cerrados A60451, A60510 y A60607 siguieron en 111000, 207300 y 293800.

`closed-orders.html` no usa `orders.total_amount`: recalcula en el navegador. El admin publicado el 2026-12-24 cobra el sobrante a su precio, no apila dos promos y baja el total a la decena.

## Auditoría más profunda (mismo día): 4 copias del cálculo, una sola corregida

El dueño notó que una promo 2x$24.000 "carga decimales" y pidió auditar a fondo. La función `fn_order_promo_discount` (SQL, `430`) y el helper compartido `admin/orders-domain.js` ya estaban bien. El problema real: el admin **duplica** este cálculo en 4 archivos independientes, cada uno con su propia copia de la fórmula. Antes de esta auditoría solo se había corregido `closed-orders.js`. Quedaban 3 copias con la fórmula vieja (promedia el precio del sobrante dentro del descuento y suma cada promo por separado):

| Archivo | Dónde se usa | Qué mostraba/escribía mal |
|---|---|---|
| `admin/orders.js` (tablero Pedidos) | Línea "🔥 Descuento: -$X" bajo cada tarjeta | Monto con decimales; el **Total** de la tarjeta no se vio afectado porque usa `order.total_amount` directo, no este cálculo |
| `admin/sent-orders.js` | Ticket y **rótulo de contra reembolso** (monto a cobrar al entregar) de pedidos Enviados | Plata real a cobrar con decimales y, si hubiera dos promos vigentes, cobrada de más |
| `admin/orders-ops.js` (PAU) | Preview de total en PAU y el recálculo que escribe `orders.total_amount` tras agregar o quitar ítems | Preview con decimales; la escritura a `total_amount` no quedaba mal porque el trigger `trg_orders_total_exclude_missing` siempre pisa ese valor con el canónico, pero sí se veían decimales en la previsualización antes de guardar |

Las 3 se corrigieron para llamar al mismo `computeOrderItemsPromoDiscount` de `orders-domain.js` (pares completos, sobrante a precio normal, una unidad en una sola promo). `sent-orders.js` y `orders-ops.js` además bajan el total final a la decena con `floorOrderTotalAr`, igual que `closed-orders.js`. `admin/order-creator.js` y `admin/pau.js` ya importaban la función compartida, así que no tenían una copia propia; solo se les subió la versión de caché (`?v=m261224`) para que el navegador no sirva la versión vieja de `orders-domain.js`.

De paso se corrigió un bug de orden en `computeOrderItemsPromoDiscount`: sin `created_at` (pedidos nuevos armados en PAU, antes de guardar), el desempate ordenaba por `"idx:0", "idx:1", "idx:10", "idx:2", ...` (comparación de texto) en vez de por índice numérico, lo que podía cubrir el ítem equivocado con la promo si había 10 o más ítems elegibles. Test de regresión: `test/orders-domain-promo-exclusive.test.mjs`.

**Nada de esto cambió el valor guardado en la base.** La escritura a `total_amount` siempre pasa por el trigger, que ya usa la función SQL `430` correcta.

Al verificar el admin publicado apareció otro desfase: PostgREST no devuelve `order_items` en orden `created_at, id`. En A60451 el 16500 (`10d6c367-…`) y el 16000 (`a90d41a2-…`) tienen el mismo `created_at`; el array traía primero el 16000, el JS lo cubría y el sobrante pasaba a ser el 16500. El descuento JS daba 24000 y la pantalla 500 más que el canónico. `c22661c` desempata por `id` cuando el ítem ya está guardado. Con eso, A60451, A60510 y A60607 coinciden con `fn_order_canonical_total`. A60451 quedó en 135000 porque el 2026-12-24 se cargó `notes.shipping` 24000: 135500 − 24500 + 24000.

Publicación admin: Firebase `catalogo-fyl-test`, 2026-12-24 12:10, rama `fix/order-total-redondeo-abajo` @ `c22661c`. NJ no se publicó.

## Lo que el redondeo no corrige

Los centavos de A60451 salen de `fn_order_promo_discount`: promedia el precio e incluye el sobrante, y suma por separado dos promos 2x $24.000 vigentes sobre las mismas unidades. El piso solo convirtió 86642.86 en 86640. El 2026-12-24 el dueño pidió que dos ofertas no se apliquen así sobre los mismos productos. El SQL `430` se aplicó en fyl-core ese día. No reescribió pedidos.

Con una sola promo, pares completos y el sobrante a su precio, A60451 queda en **111000**:
- lista cobrable 135500 (B120 12000, REGI 11000 y 7 unidades de la promo);
- se cubren PR6, PR3 Negro, PR3 suela, PR2, 68 y 460 Negro 16500 = 96500;
- 3 pares × 24000 = 72000, descuento 24500;
- queda suelto PR1 suela 16000.
El 40 de 86640 es el resto de bajar 86642.86 a la decena, después de haber restado dos veces la promo.

## Aplicación en producción (2026-12-24)

Antes de reemplazar, `fn_order_canonical_total` en fyl-core coincidía con la versión 377 (`round(..., 2)`). El trigger `trg_orders_total_exclude_missing` y `fn_order_promo_discount` no se tocaron.

Se aplicó solo `supabase/canonical/429_order_total_floor_ten.sql` con la Management API. No hubo `UPDATE` de pedidos.

Verificación posterior, solo lectura:

- `fn_order_floor_ten(48857) = 48850` y `fn_order_floor_ten(86642.86) = 86640`.
- `fn_order_canonical_total` contiene `fn_order_floor_ten`.
- md5 del trigger sigue `24c85d22d830a708dbbd027741c90e6a`; md5 de `fn_order_promo_discount` sigue `47ba634eb703c15034f42d1e2cffc48b`.
- Huella de `total_amount` de 9589 pedidos active/closing_soon/closed/sent igual antes y después: `9116d22d73276083dfc9169f2a9fcee1`.
- En ese momento A60451 seguía en 86642.86 y su canónico daba 86640. Después se redondeó a 86640 y, ya con `430`, se reescribió a 111000. A58706 sigue en 47492 (canónico 47490). A58840 sigue en 116436 (canónico 116430).
- `anon` y `authenticated` no pueden ejecutar `fn_order_floor_ten` ni `fn_order_canonical_total`.
- `npm run check:prod-schema` OK después de aplicar, incluidas `fn_order_canonical_total` y `fn_order_floor_ten`.

Credenciales: token de Management API de Supabase CLI para el DDL y la lectura de definiciones; clave de servicio de la carpeta base solo para lecturas REST/RPC. No se imprimieron.

Rollback: `supabase/canonical/429_ROLLBACK_order_total_floor_ten.sql`. Los totales ya reescritos no vuelven solos.

No se corrió el `UPDATE` de prueba de `429_order_total_floor_ten_tests.sql` sobre A60451, para no cambiar el total guardado.

## Deuda

Pedidos `sent` históricos cuyo total no es múltiplo de 10 (varios con `.67` o `.68`) siguen igual hasta que se editen. Bajarlos todos requiere un `UPDATE` aparte y OK explícito.
