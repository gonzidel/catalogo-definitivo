# Retiro local

Última revisión: 2026-12-16

## VERIFICADO EN CÓDIGO

### Tablero `/admin/retiro`: quién puede aparecer (CANÓNICA)

Estado: Vigente — incidente A60172 (2026-12-16)  
Fuente: `nj/lib/orders/board-scope.ts`, `classification.ts`, `order-queries.ts`  
Chequeo prod: `npm run check:retiro-board`  
Nota: `docs/FYL-Obsidian/83-FIX-SEDE-NO-ESPEJAR-EN-RETIRO-2026-12-16.md`, `84-HARDENING-RETIRO-BOARD-INVARIANTS-2026-12-16.md`

**CANÓNICA:** en `/admin/retiro` solo entran pedidos con **señal explícita de local**:

- `notes.kanban_scope = local_pickup` (botón Local / Enviar al local / Depósito inverso)
- espejo caja (`retiro_origin` ∈ {`public_sales`,`retiro`,`admin_local`} o `mirrored_from_local_order`)
- `local_deferred_pickup` (checkout diferido 36 h)
- `notes.local_pickup_fulfilled_at` (ya cobrado en local)

**Prohibido** como criterio de membresía de Retiro:

- transporte del perfil (SEDE, MyM, «Retira local», etc.)
- geo (Chaco / Corrientes Capital / …)
- ítems en espera «pregunta al local» (`waiting` + depósito `venta-publico`) en un pedido de **Pedidos**

Espejo cruzado permitido **solo** Retiro → Pedidos: un pedido que **sí** es de Retiro con espera depósito puede verse en `/admin/orders` → Espera. Nunca al revés.

Si el local necesita ver una pregunta de un envío SEDE/MyM, eso se gestiona en **Pedidos** (campana/cola), no metiendo el pedido en Retiro.

### Dos conceptos distintos

Estado: Vigente en código  
Fuente: Dominio de pedidos, tablero Retiro y SQL  
Última revisión: 2026-09-23

No deben tratarse como sinónimos:

- **Retira Local común:** método de entrega de un pedido normal. El pedido usa el circuito normal de stock, pero el cierre puede esperar la venta/cobro presencial.
- **`local_deferred_pickup`:** modalidad diferida. Checkout crea líneas `awaiting_apartado` y evita el compromiso normal inmediato de stock; luego el equipo resuelve el apartado desde el flujo administrativo.

### Superficie administrativa

- Ruta Next.js: `/admin/retiro`.
- Usa la misma lógica base de clasificación que pedidos, con alcance de retiro.
- Contempla activos, apartados, espera, cerrados, stock pendiente, cancelados y vencidos según estado e ítems.
- Migraciones 311-317 mantienen un espejo `local_orders`/retiro y textos operativos asociados.

### Finalización de venta presencial

Para retiro común, la solicitud de cierre del cliente puede dejar el pedido abierto hasta que se complete la venta/cobro. La acción administrativa `finalizeRetiroOrderSale` llama a `rpc_finalize_local_order_to_public_sale`:

1. valida el pedido y su elegibilidad;
2. crea o vincula una `public_sale`;
3. registra `public_sales.local_order_id`;
4. cierra el pedido/espejo de retiro de forma coherente;
5. conserva la trazabilidad necesaria de stock y cobro.

La RPC tiene protección contra duplicación y pruebas SQL dedicadas en la migración 334.

### Stock diferido

Las líneas `awaiting_apartado` no deben interpretarse como unidades ya descontadas por el checkout normal. Las operaciones posteriores de apartado, espera, faltante o cancelación tienen reglas propias y deben mantener el vínculo con las fuentes cuando exista consumo físico.

## CONTEXTO CONFIRMADO POR EL NEGOCIO

Estado: Vigente como regla deliberada  
Fuente: Contexto confirmado por responsable del negocio; coincidencia parcial con código  
Última revisión: 2026-09-23

- **CANÓNICA:** en `local_deferred_pickup`, crear el pedido no descuenta ni reserva stock inmediatamente. El personal del local verifica físicamente y solo después confirma/aparta, marca listo y avisa.
- **CANÓNICA:** antes de esa confirmación no se debe comunicar que el producto está reservado. Después de confirmar y comprometer físicamente el stock, puede comunicarse como reservado y listo para retirar.
- **NEGOCIO CONFIRMADO:** si el pedido utiliza `local_deferred_pickup`, no aplica el mínimo general web de 4 productos. La ubicación puede habilitar la modalidad, pero no es la definición comercial de la excepción.
- **CANÓNICA:** una vez que un pedido de retiro local fue preparado y se comunicó como **listo para retirar**, el cliente dispone de **36 horas**. El plazo comienza con esa confirmación/comunicación, no con la creación del pedido.
- **CANÓNICA:** cumplidas las 36 horas sin retiro, el pedido puede desarmarse y los productos dejan de mantenerse reservados para ese cliente.
- **HISTÓRICA:** las referencias de 24 horas, 24–36 horas, 48 horas y frases como "hasta mañana 15:00" quedan reemplazadas por la regla de 36 horas para retiro local.
- El lugar de retiro utilizado es **Av. Alberdi 1099**, presentando nombre o número de pedido. Esto está también en `customer-status-message.ts`; no se documenta aquí como domicilio legal.

### Cambios en el local físico

**Clasificación: NEGOCIO CONFIRMADO.** Fuente: Contexto confirmado por responsable del negocio.

- Para compras o retiros atendidos en el local, el cliente puede acercarse a realizar un cambio.
- En calzado, el producto debe encontrarse en condiciones adecuadas.
- La política confirmada es principalmente de cambio; no se debe prometer automáticamente una devolución de dinero.
- Plazo máximo, empaque, comprobante, excepciones por uso/deterioro y tratamiento de categorías distintas del calzado continúan pendientes.

### Implementación actual a distinguir

- **TÉCNICA VERIFICADA:** el plazo corto se implementa como 36 horas ajustadas a las 15:00 según zona/fecha para el flujo diferido identificado por el código.
- **TÉCNICA VERIFICADA (423, 2026-12-15):** el timer ya no arranca mientras queden ítems `awaiting_apartado` / `waiting`; al marcar espera se limpia un plazo prematuro; al armar el mensaje de campana «listo para retirar» (`rpc_record_admin_local_wait_resolution`) se refresca `dismantle_at` con `fn_compute_local_pickup_deadline(now())`. Alineado a la regla canónica de 36 h desde la comunicación. Rollback: `423_ROLLBACK_retiro_local_deadline_on_ready_message.sql` + reaplicar 317/322/312 si hace falta.
- **HISTÓRICA:** antes de 423 (migración 309), el contador arrancaba en el primer `picked` y podía dejar el mensaje de campana con un plazo ya vencido («hoy a las…»). Ver nota Obsidian 81.
- **CONTRADICCIÓN:** `ActiveOrderTab.tsx` todavía muestra una guía de 24 horas y también contiene un estado final con 48 horas; `shipping-helpers.ts` y el fallback de `customer-status-message.ts` usan 48 horas. Esos textos contradicen la regla canónica de 36 horas. El retiro común también debe alinearse al plazo comercial confirmado cuando se comunique que está listo.
- **TÉCNICA VERIFICADA:** `getOrderCloseMinimumUnits` devuelve 1 en localidades de retiro corto basándose en provincia/ciudad. La regla comercial depende de `local_deferred_pickup`; el posible acoplamiento queda en `11_PROBLEMAS_Y_FIXES.md`.

### Reglas importantes

| Regla | Estado | Fuente | Revisión |
|---|---|---|---|
| `/retiro` solo con señal explícita de local; nunca Pedidos→Retiro por waiting/transporte/geo | CANÓNICA | A60172 + `board-scope` + `check:retiro-board` | 2026-12-16 |
| La consulta de candidatos de `/retiro` acepta `notes` compacto y con espacio tras `:` (`jsonb::text` al agregar productos). A59969 desapareció por buscar solo la forma compacta | TÉCNICA VERIFICADA | `RETIRO_NOTES_ILIKE_PATTERNS` | 2026-12-22 |
| Retiro común y retiro diferido son flujos diferentes | Verificado | Código y migraciones 307-320 | 2026-09-23 |
| Retiro común puede esperar venta/cobro antes del cierre | Verificado | `rpc_customer_request_close` y dominio admin | 2026-09-23 |
| La finalización presencial vincula pedido y venta pública | Verificado | Migración 334 | 2026-09-23 |
| `awaiting_apartado` no equivale a stock físico ya consumido | Verificado | Checkout diferido | 2026-09-23 |
| La excepción al mínimo normal es por `local_deferred_pickup` | NEGOCIO CONFIRMADO | Contexto del responsable | 2026-09-23 |
| El retiro local listo dispone de 36 horas desde su comunicación | CANÓNICA | Contexto del responsable + implementación parcial | 2026-09-23 |
| Tras 36 horas sin retiro puede desarmarse y liberarse la reserva | CANÓNICA | Contexto del responsable | 2026-09-23 |
| Av. Alberdi 1099 es el lugar usado en mensajes de retiro | Confirmado por negocio y código | Contexto + `customer-status-message.ts` | 2026-09-23 |

## Tablas y RPCs clave

- Tablas: `orders`, `order_items`, `local_orders`, `public_sales`, `order_item_stock_sources`.
- RPCs: `rpc_customer_request_close`, `rpc_finalize_local_order_to_public_sale`, RPCs de apartado, espera, faltante y cancelación.

## Archivos clave

- `nj/app/admin/retiro/page.tsx`
- `nj/lib/orders/board-scope.ts` (+ `board-scope.test.ts` invariantes)
- `nj/lib/orders/domain.ts`
- `nj/lib/orders/classification.ts`
- `nj/lib/orders/retiro-finalize-sale.ts`
- `nj/lib/orders/retiro-deposit-waiting.ts`
- `supabase/tools/check-retiro-board-invariants.mjs`
- `supabase/canonical/309_local_deferred_pickup_flow.sql`
- `supabase/canonical/311_mirror_local_order_to_retiro.sql`
- `supabase/canonical/312_retiro_zona_espera_deferred_stock.sql`
- `supabase/canonical/334_finalize_local_order_to_public_sale.sql`

## INFERIDO / DESCONOCIDO

- **Inferido:** el tablero separado busca adaptar la operación física del local sin duplicar por completo el dominio de pedidos.
- **Desconocido:** criterio comercial para ofrecer retiro común versus diferido a cada cliente.
- **Desconocido:** política de señas, penalidades y procedimiento operativo exacto de desarme/liberación después de las 36 horas.
- **Desconocido:** quién cobra, quién confirma el apartado y qué controles físicos acompañan cada transición.
- **Desconocido:** plazo máximo, empaque, comprobante, excepciones por uso/deterioro y reglas para cambios de categorías distintas del calzado.
- **Desconocido:** si las migraciones locales más recientes del flujo están desplegadas en producción.
