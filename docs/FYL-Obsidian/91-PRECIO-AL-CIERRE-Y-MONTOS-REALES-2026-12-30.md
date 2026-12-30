# Precio fijo al cierre y montos reales en todas las pantallas — 2026-12-30

**Estado al escribir (30/12/2026, 12:50 ART):**

- SQL `438` y `438b`: aprobados por Gonzalo para aplicar el 30/12 después de las 15:00 ART. **Sin aplicar** al escribir. Verificar en la base antes de darlos por desplegados.
- NJ y admin: cambios en la rama `cursor/total-aviso-real-a5d6`. **Sin publicar.**
- SQL `383_closed_message_canonical_total`: ya estaba aplicado en fyl-core; acá solo se versiona. No volver a correrlo.

## Reglas (NEGOCIO CONFIRMADO, 30/12/2026)

1. En un pedido cerrado sin pagar queda fijo el precio del cierre. Si cambian los productos se recalcula con las promos que regían al cierre.
2. Un producto agregado después del cierre usa las promos del cierre.
3. Reabrir el pedido libera lo fijado.
4. Lo ya enviado queda así y se asume la diferencia: no se corrigen datos ni se reclama.
5. Antes de despachar, el panel tiene que mostrar cuando el total vigente difiere del último informado, con los dos montos y la forma de copiar el aviso actualizado. Sin envíos automáticos.
6. A60607 se cobra $293.800: se había cerrado con la promo restada dos veces y ese monto no se congela.

## Causas (TÉCNICA VERIFICADA)

| Caso | Causa | Estado |
|---|---|---|
| A60694: tarjeta $76.400, real $56.500 | `rpc_cancel_order_item(_units)` restaba el total antes de cancelar el renglón y el trigger lo pisaba | Corregido por `436` (aplicado el 29/12). Ver [[90-TOTAL-PEDIDO-DESFASADO-2026-12-29]] |
| A60607: aviso enviado $221.800, correspondían $293.800 | El texto del aviso es una foto del momento del cierre. El total guardado se corrigió el 24/12; el texto no | Arreglado en esta rama |
| A60592, A60573, A60379: informado un total, cambiaron los productos y salió sin reenviar | Nada comparaba lo informado con lo vigente antes de despachar | Arreglado en esta rama |

`payment_confirmed_at` no prueba un cobro: `rpc_enqueue_customer_closed_notifications` lo completa al cerrar retiro local, "otros" y cierres manuales. Prueban cobro: factura aprobada, retiro entregado (`notes.local_pickup_fulfilled_at`) o confirmación en Pagos (`admin_order_payment_pending.confirmed_at`).

## Qué monto se muestra

| Pedido | Número |
|---|---|
| Enviado, facturado o cobrado | El registrado. Recalcularlo con las promos de hoy cambiaría montos que fueron correctos |
| Cerrado sin cobro | El total real de la base (`rpc_closed_order_products_total`). Si difiere del guardado, se avisa |
| Cerrado "pagado" sin comprobante | El registrado, con advertencia y el cálculo de hoy al lado |
| Abierto | `orders.total_amount` (la base lo sincroniza) |

Productos y envío de Correo van separados; con envío cargado se muestra además el total a cobrar. Si el total no se puede calcular, se avisa y no se copia un monto viejo.

Reglas en `nj/lib/orders/order-amounts.ts` y su espejo `admin/order-amounts.js`; "informado" en `nj/lib/orders/informed-total.ts` y `admin/informed-total.js`. El test `order-amounts-parity.test.ts` compara ambos.

**Informado** = montos del último aviso de cierre copiado o enviado. Copiar un aviso lo registra como una fila nueva ya cerrada en `admin_order_message_notifications`. Un pedido sin aviso copiado no alerta.

## Inventario de montos

| Lugar | De dónde sale | Estado |
|---|---|---|
| NJ `/orders` y `/retiro`: tarjeta, búsqueda | Regla única | Cubierto |
| NJ campana de avisos de cierre (copiar y enviar) | Total real al momento de copiar, "antes / ahora" | Cubierto |
| NJ panel de Pagos | Regla única | Cubierto |
| NJ cobro de Retiro | La caja arma sus líneas; avisa si no coincide con el pedido | Cubierto con aviso |
| Panel de la clienta (pedido activo e historial) | `orders.total_amount` más envío de Correo, separados | Cubierto |
| `admin/closed-orders`: tarjeta, detalle, ticket, rótulo, "Imprimir todo", finalizar | Regla única; alerta antes de despachar | Cubierto |
| `admin/orders`: resumen y "marcar enviado" | Total guardado; alerta antes de despachar | Cubierto |
| `admin/pau`: resumen y WhatsApp | Total guardado | Cubierto |
| `admin/sent-orders` | Total registrado; con precio fijado usa las reglas del cierre | Parcial: el listado no trae el envío de Correo |
| Ventas diarias (`register_envio_to_daily_sales`) y conciliación contra reembolso | `orders.total_amount` | Sin cambios; siguen al total guardado, sin envío de Correo |
| Facturar desde `admin/closed-orders` | `orders.total_amount` | Sin cambios |
| **Edge `facturante-invoice`** | **Suma `price_snapshot` de cada renglón: no resta promos, ni suma extras, ni baja a la decena** | **Sin cubrir.** La factura puede no coincidir con lo cobrado |
| `admin/closed-orders`: listas de envío (Excel, impresión) | La consulta que recalcula pide `orders.shipping_amount`, que no existe, y muestran el total guardado | Sin cubrir (falla anterior) |
| Vista previa al crear o editar pedido (NJ y `order-creator.js`) | Cálculo local sin todas las promos | Sin cubrir: es vista previa, la base recalcula al guardar |
| Carrito (`CartTab`, barra flotante) | Cálculo local, antes de que exista el pedido | Sin cambios |
| `client/`, `scripts/cart-persistent.js` | Legado; `/client/dashboard*` redirige a NJ | Sin cambios |
| Caja y venta al público (`public_sales`, `local_orders`) | Otro cálculo, otra entidad | Fuera de alcance |

## Precio fijo (SQL 438)

- `438_order_close_price_lock.sql`: tabla `order_price_locks` (guarda las reglas de promo del cierre), trigger en `orders` y nueva versión de `fn_order_promo_discount`. Aborta si la función desplegada cambió.
- `438b_lock_existing_closed_orders.sql`: fija los 39 que estaban cerrados sin cobro probado a las 12:36 ART. Todo o nada: aborta si cambió una promo, si un total ya no coincide o si hay un cerrado sin cobro fuera de la lista.
- Consulta previa de las 12:44 ART: 35 siguen cerrados y coinciden; A60516, A60598, A60619 y A60702 pasaron a enviados con el mismo total; ningún cerrado nuevo. `438b` fijaría 35.
- Rollback: `438_ROLLBACK_order_close_price_lock.sql` (restaura la función, quita el trigger y libera los precios fijados). Solo lo de 438b: `DELETE FROM public.order_price_locks WHERE source = '438b';`.

### Valores de 438b, pedido por pedido

| Grupo | Pedidos |
|---|---|
| Sin marca de pago (14) | A60494 $296.500 · A60575 $38.000 · A60598 $48.000 · A60607 $293.800 · A60452 $44.500 · A60687 $12.000 · A60694 $56.500 · A60744 $43.500 · A60707 $362.400 · A60751 $447.200 · A60737 $91.000 · A60742 $194.500 · A60784 $22.000 · A60774 $158.300 |
| "Pagado" sin comprobante (25) | A56449 $299.700 · A56466 $54.800 · A56377 $91.500 · A56383 $101.300 · A56385 $164.800 · A56471 $54.500 · A56384 $88.400 · A56463 $90.000 · A56461 $43.800 · A56380 $372.600 · A56520 $115.500 · A56515 $154.400 · A56462 $161.500 · A56681 $187.800 · A56718 $92.000 · A60513 $148.900 · A60516 $90.900 · A60500 $57.000 · A60545 $140.300 · A60338 $34.200 · A60702 $108.000 · A60649 $61.500 · A60705 $44.900 · A60619 $49.800 · A60560 $57.600 |

Los cerrados con cobro probado y los ya enviados no quedan fijados: se muestra lo registrado, pero una escritura posterior del total usa las promos de ese día.

## Publicación

1. SQL: `438` y después `438b` (paso aparte, con OK).
2. NJ: desde `nj-main` con este cambio integrado, flujo de `docs/15_PRODUCCION_NJ_ACTUAL.md` (`--skip-domain`, smoke, `promote`). Sube además lo que `nj-main` tiene y `www` todavía no: totales y promos del 24/12, filas 43 y 44.
3. Admin: `firebase deploy --only hosting` desde un worktree limpio con el mismo `nj-main`; el `predeploy` compara contra lo publicado.

NJ y admin funcionan con o sin `438` aplicado.

Verificación después de publicar:

- Un cerrado cuyo aviso tenga otro monto muestra "El total cambió desde el último aviso" con Informado y Actual.
- "Copiar aviso actualizado" pega el monto actual y la alerta desaparece.
- Despachar ese pedido sin copiar abre la confirmación.
- En la campana, "Copiar con $X" coincide con la tarjeta.
- Con envío de Correo: productos + envío = total a cobrar.

Rollback: NJ, promover el deploy anterior; admin, versión anterior en Firebase Hosting. Las filas de avisos copiados quedan y no molestan a la versión anterior.

## Pruebas

- `npm run test:order-totals` (PGlite con las funciones de producción): `436`, `438`, `438b`, reapertura y rollback.
- `npx tsx --test lib/orders/*.test.ts` en `nj/`: regla de montos, paridad con el admin y los casos A60592, A60573, A60379, A60607 y A60694.
- UI a 360, 390 y 430 px contra un Supabase simulado local. No se probó contra producción.

## Verificado contra

30/12/2026 12:46 ART: `origin/nj-main` `cdff9d5`; última migración `20261230141553 437_stock_save_respects_recent_sales`; `order_price_locks` no existía; `pg_get_functiondef` (md5) de `fn_order_promo_discount` `5c73ca98`, `fn_order_canonical_total` `853c1801`, `fn_order_sync_total` `ad3d7901`, `fn_compute_closed_order_products_total` `99b4dfe5`, `rpc_closed_order_products_total` `e425d1c5`. `check-live-vs-branch` del admin OK (243 archivos) y `smoke:prod-nj` OK. El deploy de `www` se toma de `docs/15`; no se pudo consultar Vercel.

## Propuestas sin implementar

- Que `facturante-invoice` facture el total del pedido (promos y extras repartidos en los renglones). Necesita definición fiscal.
- Aviso cuando el total cambia después de enviado el mensaje y sigue sin cobrar, fuera de la tarjeta (contador en la campana).
- Dashboard de Correo con productos, envío y total en la misma fila.
