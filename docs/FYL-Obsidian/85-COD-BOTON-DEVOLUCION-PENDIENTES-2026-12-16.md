# Conciliación COD — botón Devolución en pendientes (2026-12-16)

**Clasificación:** TÉCNICA VERIFICADA en código. No publicado.

## Qué cambia

En `/admin/conciliacion-reembolso`, cada fila de **Pedidos pendientes de rendir** tiene un botón **Devolución** si la cuenta tiene permiso `conciliacion-reembolso` / `edit`.

Pide confirmación en la misma celda. Al confirmar llama `rpc_mark_order_as_devolucion` (la misma de `admin/sent-orders.js`): el pedido pasa a `devolución` y el stock de las líneas vuelve al depósito. Después sale de la lista, porque el universo COD solo incluye `status = sent` y pago `Contra Reembolso`.

## Qué no hace

- No aparece si el pedido ya está en una rendición viva (borrador, esperando confirmación o confirmada). Esas filas dicen «En rendición».
- No anula una rendición ni toca pagos ya conciliados.
- No está en producción hasta un deploy de NJ.

## Caso que lo motivó

A53488 (Guillermo Augusto Scaglia, SEDE, 01/06/2026) seguía en pendientes porque en la base el estado era `sent`. No había registro de devolución. El botón existe para marcarlo desde esta lista, con el mismo efecto de stock que en pedidos enviados.
