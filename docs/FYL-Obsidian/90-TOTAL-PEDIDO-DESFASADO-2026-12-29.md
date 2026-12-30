# Total guardado distinto del real (A60622) — 2026-12-29

**Estado:** SQL `436` **aplicado** en fyl-core el 2026-12-29 (17:31 UTC) con OK del dueño. No requiere publicar NJ ni admin.

## Síntoma

A60622 (cerrado, contra reembolso): la tarjeta mostraba $1.500.200 y el mensaje copiado de WhatsApp $1.452.200. El real es $1.452.200. La tarjeta muestra `orders.total_amount`; el mensaje usa `fn_order_canonical_total`.

## Causa (TÉCNICA VERIFICADA)

`total_amount` solo se recalcula cuando alguien escribe esa columna (`trg_orders_total_exclude_missing`). Dos caminos la escriben antes de terminar de tocar los renglones:

- `rpc_split_order_item_status` inserta el renglón `missing` (el trigger 356 escribe el total) y recién después borra el original. En ese instante el total cuenta las dos líneas. Es lo que pasó en A60622 el 2026-12-26 a las 10:49:31 UTC (PR4 talle 39, 4 unidades). Los logs de la API muestran la RPC llamada desde `www`.
- `rpc_cancel_order_item` y `rpc_cancel_order_item_units` escriben el total y después cancelan el renglón: la última cancelación no se descuenta. Explica A60692, A60646, A60487 y A60694.

Reproducido en PGlite con las funciones de producción y los renglones de A60622: sin 436 queda 1500200; con 436, 1452200.

## Arreglo (`436_order_total_sync_on_items.sql`)

Triggers diferidos (corren al COMMIT) sobre `order_items` (alta, baja y cambios que mueven el total) y sobre `orders` al pasar a `closed`. Llaman a `fn_order_sync_total`, que bloquea el pedido y escribe el canónico solo si difiere. Alcance: `active`, `closing_soon`, `closed`, `sent`. No cambia funciones existentes, stock ni frontend.

Regla para código nuevo: no hace falta escribir `total_amount` al tocar renglones; la base lo sincroniza.

- Rollback: `436_ROLLBACK_order_total_sync_on_items.sql`.
- Verificación: `436_order_total_sync_on_items_tests.sql` (solo lectura).
- Datos: `436_fix_pedidos_desfasados.sql`, ejecutado el 2026-12-29 con OK del dueño.

## Aplicación y verificación (2026-12-29)

- Los 3 triggers quedaron activos y diferidos; `anon` y `authenticated` no pueden ejecutar `fn_order_sync_total`.
- Totales corregidos: A60622 1500200 → 1452200, A60692 155900 → 136000, A60646 43300 → 36000, A60487 55000 → 21000.
- Entre abiertos y cerrados desde el 2026-12-24 queda desfasado solo A60694 (a propósito).
- `npm run check:prod-schema` OK antes y después, incluido `fn_order_sync_total`.

## Límites

- Cambiar o desactivar una promo, o editar `promotion_items`, no recalcula pedidos hasta que cambie un renglón o se cierren. Si la promo 2x se desactiva y después se toca un renglón de un pedido viejo, ese pedido pierde el descuento (ya pasaba con cualquier escritura del total).
- Editar solo `notes` (extras) sin escribir el total no dispara hasta el cierre.

## Sin corregir

- Cerrados anteriores con diferencia: A56703 (−52000), A58058 (−12000), A58840 (+6), A58706 (+2). No se auditaron uno por uno.

## Corregido después (2026-12-30, con OK del dueño)

- A60694: 76400 → 56500 (productos; con envío $13.300 suma $69.800), 12:10 ART.
- A59317 → 203000 y A60420 → 20000, 12:31 ART.

El aviso copiado, el precio al cierre y el resto de las pantallas: [[91-PRECIO-AL-CIERRE-Y-MONTOS-REALES-2026-12-30]].

## Evidencia y credenciales

Token de Management API de Supabase CLI: consultas `SELECT`/`EXPLAIN`, lectura de logs, el DDL de `436` y el `UPDATE` de los 4 pedidos. No se imprimió.
