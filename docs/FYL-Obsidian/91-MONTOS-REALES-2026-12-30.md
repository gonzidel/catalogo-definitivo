# Montos reales de pedidos en avisos y pantallas — 2026-12-30

**Estado al escribir (30/12/2026, 13:20 ART):**

- NJ y admin: cambios en la rama `cursor/total-aviso-real-a5d6`. **Sin publicar.**
- No necesita SQL nuevo. Usa `rpc_closed_order_products_total` (`383_closed_message_canonical_total`, ya aplicada en fyl-core; acá solo se versiona, no volver a correrla).

## Reglas (NEGOCIO CONFIRMADO, 30/12/2026)

1. No se fija el precio del cierre. Si la promo venció y el pedido cerrado se reabre, vale el cálculo de ese momento (Gonzalo, 13:10 ART).
2. Lo ya enviado queda así y se asume la diferencia: no se corrigen datos ni se reclama.
3. Antes de despachar, el panel tiene que mostrar cuando el total vigente difiere del último informado, con los dos montos y la forma de copiar el aviso actualizado. Sin envíos automáticos.
4. A60607 se cobra $293.800: se había cerrado con la promo restada dos veces.

**TÉCNICA VERIFICADA:** `fn_order_promo_discount` aplica las promos con estado `active` según el día en que se cargó cada producto. Por eso el total real de un cerrado cambia si la promo se desactiva o se edita; al copiar el aviso, NJ lo advierte.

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

El redondeo a la decena es solo de productos: el envío de Correo se suma y se compara exacto. Productos y envío de Correo van separados; con envío cargado se muestra además el total a cobrar. Si el total no se puede calcular, se avisa y no se copia un monto viejo.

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
| `admin/sent-orders`: detalle, ticket y rótulo | `orders.total_amount` más envío de Correo; decide el estado del pedido | Cubierto. Las líneas de promo del ticket se arman aparte y pueden no sumar |
| Ventas diarias (`register_envio_to_daily_sales`) y conciliación contra reembolso | `orders.total_amount` | Sin cambios; siguen al total guardado, sin envío de Correo |
| Facturar desde `admin/closed-orders` | `orders.total_amount` | Sin cambios |
| **Edge `facturante-invoice`** | **Suma `price_snapshot` de cada renglón: no resta promos, ni suma extras, ni baja a la decena** | **Sin cubrir.** La factura puede no coincidir con lo cobrado |
| `admin/closed-orders`: listas de envío (Excel, impresión) | La consulta que recalcula pide `orders.shipping_amount`, que no existe, y muestran el total guardado | Sin cubrir (falla anterior) |
| Vista previa al crear o editar pedido (NJ y `order-creator.js`) | Cálculo local sin todas las promos | Sin cubrir: es vista previa, la base recalcula al guardar |
| Carrito (`CartTab`, barra flotante) | Cálculo local, antes de que exista el pedido | Sin cambios |
| `client/`, `scripts/cart-persistent.js` | Legado; `/client/dashboard*` redirige a NJ | Sin cambios |
| Caja y venta al público (`public_sales`, `local_orders`) | Otro cálculo, otra entidad | Fuera de alcance |

## Publicación

1. NJ: desde `nj-main` con este cambio integrado, flujo de `docs/15_PRODUCCION_NJ_ACTUAL.md` (`--skip-domain`, smoke, `promote`). Sube además lo que `nj-main` tiene y `www` todavía no: totales y promos del 24/12, filas 43 y 44.
2. Admin: `firebase deploy --only hosting` desde un worktree limpio con el mismo `nj-main`; el `predeploy` compara contra lo publicado.

Verificación después de publicar:

- Un cerrado cuyo aviso tenga otro monto muestra "El total cambió desde el último aviso" con Informado y Actual.
- "Copiar aviso actualizado" pega el monto actual y la alerta desaparece.
- Despachar ese pedido sin copiar abre la confirmación.
- En la campana, "Copiar con $X" coincide con la tarjeta.
- Con envío de Correo: productos + envío = total a cobrar.

Rollback: NJ, promover el deploy anterior; admin, versión anterior en Firebase Hosting. Las filas de avisos copiados quedan y no molestan a la versión anterior.

## Pruebas

- `npm run test:order-totals` (PGlite con las funciones de producción): la sincronización del total de `436`.
- `npx tsx --test lib/orders/*.test.ts` en `nj/`: regla de montos, paridad con el admin y los casos A60592, A60573, A60379, A60607 y A60694.
- UI a 360, 390 y 430 px contra un Supabase simulado local. No se probó contra producción.

## Verificado contra

30/12/2026 12:46 ART: `origin/nj-main` `cdff9d5`; última migración `20261230141553 437_stock_save_respects_recent_sales`; `pg_get_functiondef` (md5) de `fn_order_promo_discount` `5c73ca98`, `fn_order_canonical_total` `853c1801`, `fn_order_sync_total` `ad3d7901`, `fn_compute_closed_order_products_total` `99b4dfe5`, `rpc_closed_order_products_total` `e425d1c5`. `check-live-vs-branch` del admin OK (243 archivos) y `smoke:prod-nj` OK. El deploy de `www` se toma de `docs/15`; no se pudo consultar Vercel.

## Propuestas sin implementar

- Que `facturante-invoice` facture el total del pedido (promos y extras repartidos en los renglones). Necesita definición fiscal.
- Aviso cuando el total cambia después de enviado el mensaje y sigue sin cobrar, fuera de la tarjeta (contador en la campana).
- Dashboard de Correo con productos, envío y total en la misma fila.
