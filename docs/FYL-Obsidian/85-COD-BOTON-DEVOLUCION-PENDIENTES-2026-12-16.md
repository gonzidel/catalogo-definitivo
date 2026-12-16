# Conciliación COD — botón Devolución en pendientes (2026-12-16)

**Clasificación:** TÉCNICA VERIFICADA. Las funciones `426` y `427` y la pantalla están en producción desde el 2026-12-16 (`dpl_2yvNQvkwbdBZpLL9dZQLU2QmjkKU`, commit `61055c4`). El código entró a `nj-main` el mismo día (PR #46).

## Qué cambia

En `/admin/conciliacion-reembolso`, cada fila de **Pedidos pendientes de rendir** tiene un botón **Devolución** si la cuenta tiene permiso `conciliacion-reembolso` / `edit`.

Pide confirmación en la misma celda y pregunta si el stock vuelve:

- **Sí, reingresar:** `rpc_mark_order_as_devolucion` (la misma de `admin/sent-orders.js`). El pedido pasa a `devolución` y el stock de las líneas vuelve al depósito.
- **No, solo marcar:** `rpc_mark_order_as_devolucion_sin_stock` (migración `426`, aplicada en producción el 2026-12-16). Solo cambia el estado. No mueve stock, ítems ni `sent_at`. Pensada para pedidos viejos cuya mercadería no tiene que reingresar. Verificado: la función existe, es `security definer`, no menciona tablas de stock, y `rpc_mark_order_as_devolucion` sigue igual. `anon` no tiene `EXECUTE`.

En los dos casos sale de la lista, porque el universo COD solo incluye `status = sent` y pago `Contra Reembolso`. El estado `devolución` sigue siendo irreversible.

## Qué no hace

- No aparece si el pedido ya está en una rendición viva (borrador, esperando confirmación o confirmada). Esas filas dicen «En rendición».
- No anula una rendición ni toca pagos ya conciliados.
- Publicado en `www` el 2026-12-16. Hace falta recargar la pantalla para ver la columna.

## Rendido

Al lado de Devolución hay un botón **Rendido**. Pide confirmación y llama a `rpc_cod_mark_order_rendido` (migración `427`, aplicada en producción el 2026-12-16).

- Anota el pedido en `cod_manual_settlements`.
- No cambia `orders.status`, no mueve stock y no crea una planilla.
- Sale de pendientes porque el dashboard salta esos ids.
- Tampoco vuelve a aparecer como candidato de matching ni en la búsqueda manual.
- No suma en los totales conciliados: no es plata cobrada.
- Si el pedido ya está en una rendición viva, el botón no está (la celda dice «En rendición») y la función también lo rechaza.

Verificado en fyl-core: la función es `security definer`, no menciona stock ni hace `update` de `orders`, la tabla está vacía, RLS activo y `authenticated` solo tiene `SELECT`. `anon` no tiene `EXECUTE` ni acceso a la tabla. Tras crear la tabla, los privilegios por defecto habían dejado escritura a `authenticated`; se revocó en el mismo turno. La pantalla está en `www` (`dpl_2yvNQvkwbdBZpLL9dZQLU2QmjkKU`). Hace falta recargar para ver el botón.

## Caso que lo motivó

A53488 (Guillermo Augusto Scaglia, SEDE, 01/06/2026) seguía en pendientes porque en la base el estado era `sent`. No había registro de devolución. El botón existe para marcarlo desde esta lista y elegir si el stock vuelve.
