# 78 · Pedido cerrado y vacío en Retiro (A59569) · 2026-12-02

**Estado:** reparación de datos **EJECUTADA el 2026-12-02 12:25 (AR)** por el usuario en el SQL Editor (verificado en solo lectura, ver abajo); migración 414 **aprobada por el usuario, probada en PGlite, pendiente de aplicar**; cambios del panel en la rama `fix/pedido-cerrado-vacio-retiro`, sin publicar.

## Qué pasó (TÉCNICA VERIFICADA con lectura de producción, solo SELECT)

Clienta Danna Duarte, pedido **A59569** (perfil SEDE, Contra Reembolso):

1. El pedido se pasó de Pedidos a Retiro (`kanban_scope = local_pickup`, `retiro_origin = moved_from_orders`). El transporte siguió siendo SEDE.
2. Los 4 pares apartados (`picked`) se cancelaron. Cancelar un ítem ya apartado **no devuelve stock** (hace falta el ✓ del admin con `rpc_remove_order_item_restore_stock`), así que el stock quedó descontado y los ítems en Cancelados.
3. La marca `notes.customer_requested_close` quedó persistida. El pedido se cerró (COD, total $0) y `rpc_enqueue_customer_closed_notifications` (321) generó el aviso "pedido finalizado, $0, abonalo al transportista": calcula la categoría por el nombre del transporte (SEDE → COD) e ignora el tablero Retiro y el total 0.
4. Un pedido `closed` sin entregar cuenta como el pedido abierto de la clienta (`orders_one_open_per_customer_idx`), así que "Nuevo pedido manual" quedó bloqueado. El modal no decía dónde estaba el pedido ni que estaba vacío.
5. En el celular el tablero Retiro abre en **Activos**; Apartados y Cerrados viven en el menú ☰, por eso las chicas del local "no lo encontraban". No existe búsqueda global entre columnas (la búsqueda es por columna).

Quién cerró el pedido el 1/12 no está probado.

## Reparación de datos

**Por qué llegó a $0 (confirmado por el usuario, 2026-12-02):** los pares se vendieron por otro lado sin pasar por el pedido y después los admin quitaron los productos del pedido; el pedido quedó vacío y se cerró.

**Decisión de stock (usuario):** esas ventas **no se registraron** en el sistema, por lo que el descuento del pedido es el único registrado. Se borra el pedido **sin devolver stock** (devolverlo crearía 4 pares fantasma). Esto reemplaza el plan inicial de devolver +1.

`supabase/data-fixes/2026-12-02_A59569_danna_duarte_borrar_sin_reingreso_de_stock.sql`: una transacción que usa la RPC oficial `rpc_remove_order_item_restore_stock(item, false)` (impersonando a un admin) para los 4 ítems; el último ítem elimina el pedido vacío vía `maint_try_delete_order_if_eligible` (queda fila en `order_empty_deletion_audit`). Con guardas (pedido, cliente, estado `closed`, exactamente 4 ítems cancelados) y verificación de que el stock no cambia. **Lo corre una persona en el SQL Editor de fyl-core** (el agente no tiene conexión directa a Postgres).

**Ejecución y verificación (2026-12-02, solo lectura):** el pedido A59569 y sus ítems ya no existen; `order_empty_deletion_audit` tiene 1 fila (15:25 UTC); `stock_history` tiene 4 filas `quitado_sin_reingreso` con `stock_before = stock_after` (2f65f0ba/39 975, 2f65f0ba/37 964, 4db181db/38 982, cb1401dc/40 992). El SQL Editor mostró `42P01 relation _fix_stock_before does not exist` pese a que los cambios se aplicaron: la tabla temporal `ON COMMIT DROP` no sobrevive en el editor; el error vino de la verificación final, no de los cambios. Para futuros data-fixes en el SQL Editor: no usar tablas temporales, guardar la foto previa en variables dentro de un único bloque `DO`.

Nota: la RPC también resta `reserved_qty` por ítem (con `greatest(..., 0)`); es el comportamiento normal del ✓ de Cancelados.
## Prevención

### Base de datos: `supabase/canonical/414_guard_cierre_sin_productos_y_retiro.sql` (+ ROLLBACK + tests)

| Cambio | Función |
|---|---|
| Cerrar sin ningún ítem `picked` falla: "No se puede cerrar un pedido sin productos" | `rpc_close_order` |
| La clienta no puede pedir cierre sin productos vivos; un pedido en Retiro (`kanban_scope`, `local_deferred_pickup` o transporte "retira local") **no** se cierra como envío (`closed:false`, `local_pickup:true`) | `rpc_customer_request_close` |
| No se genera aviso si el pedido está en Retiro ni si el total es 0 (`skipped`, `retiro_board` / `empty_total`) | `rpc_enqueue_customer_closed_notifications` |

Prueba local (PGlite con tablas simuladas; 7 escenarios antes / después / después del rollback): antes de la 414 el pedido vacío se cierra y genera el aviso COD de $0; después falla; los envíos normales no cambian; el rollback vuelve exactamente al comportamiento anterior. **No se probó contra producción**: las guardas de huella (`canonical:354/351/321`) abortan si el cuerpo en vivo difiere.

> **Decisión de negocio a confirmar (PED-07):** los bloques `-- [RETIRO]` asumen que un pedido que está en el tablero Retiro se retira en el local y no recibe aviso de transportista. Si no es así, quitar solo esos bloques.

### Panel `nj/`

- `lib/orders/existing-order-hint.ts` (+ test, 16 pruebas pasan con board-scope): `describeExistingOrder` (abierto / cerrado con productos / cerrado vacío + "Retiro → Cerrados") y `describeMoveDestination`.
- `OrderCreateModal`: el aviso de pedido existente dice dónde está. Si está cerrado y sin productos ofrece **Reabrir pedido** (`rpc_revert_order_to_picked`) en lugar de "Agregar al pedido existente"; al reabrirlo queda en Cancelados para confirmar los ✓ de stock y que se elimine solo.
- `OrderActions` / `useOrders.moveOrderToOtherBoard`: el cartel de confirmación y el aviso posterior nombran tablero y columna ("Retiro → Cerrados", con la pista del menú ☰ en celular) y el número de pedido.

## Deuda restante

- Búsqueda global por clienta entre todas las columnas (hoy es por columna). Sin implementar.
- Elegir la columna inicial de Retiro en celular.
- Aplicar 414 en producción (requiere aprobación explícita) y publicar el panel (flujo de `FYL-NJ-Deploy-No-Pisar`).
- Confirmar si se envió a Danna el aviso erróneo de $0 / transportista (07:26 AR) y corregirlo con ella.
