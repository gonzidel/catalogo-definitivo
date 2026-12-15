# 81 — Auditoría: campana Retiro / plazo tras espera Depósito (2026-12-15)

**Estado:** migración **423** aplicada en fyl-core (`dtfznewwvsadkorxwzft`) el 2026-12-15 (autorizada). Código en rama `fix/retiro-campana-plazo-espera-deposito` (paridad TS + Confirmar).  
**Reporte:** al confirmar en Depósito un ítem en espera, el mensaje de la campana de `/retiro` parecería hablar de un pedido “vencido hace N días”.

## Flujo real

1. Pedido `local_deferred_pickup` en `/admin/retiro` (Activos).
2. ✓ / ⏳ Depósito / ✕ → **Confirmar** → `rpc_upsert_admin_local_wait_snapshot` (guarda `pickup_deadline_at` = `orders.dismantle_at` si ya existe).
3. En Espera (también visible en `/admin/orders`), Depósito hace ✓ → `rpc_mark_order_items_picked` + `rpc_record_admin_local_wait_resolution`.
4. Al resolver el **último** ítem en espera → INSERT `admin_order_message_notifications` (`kind=local_wait_resolved`) con texto de `fn_build_retiro_local_customer_status_message`.

Fuentes: `OrderCard.tsx` (`saveLocalWaitSnapshotFromConfirm`), `useOrders.ts` (`markItemPicked`), migraciones `309`, `314`–`317`, `322`. Docs: `08_RETIRO_LOCAL.md`, `05-FLUJO-PEDIDOS.md`, `14_EJEMPLOS_DE_MENSAJES.md`.

## Hallazgos

### 1. No existe el copy «vencido hace N días» en ese mensaje

El template de campana post-espera dice «listo para retirar» + «Tenés tiempo hasta …».  
Los textos de vencimiento (`buildExpiredOrderMessage` / `buildExpiryWarningMessage`) viven en la **card** (columna Vencido / por vencer), no se insertan como `local_wait_resolved`.

### 2. CONTRADICCIÓN de plazo (causa raíz)

- **CANÓNICA** (`08_RETIRO_LOCAL.md`): 36 h desde que se comunica «listo para retirar».
- **Código** (`fn_start_local_pickup_timer_if_needed`, 309/310): arranca en el **primer** `picked`.

Si se aparta algo y otro ítem queda días en espera Depósito, al confirmar el mensaje usa un `dismantle_at` ya viejo (o el del snapshot).

### 3. Template enmascara plazos pasados

En `fn_build_retiro_local_customer_status_message` / `formatPickupDeadlineForMessage`: si `días <= 0` → escribe **«hoy a las HH:MM»**, aunque el plazo haya vencido hace varios días. Nunca dice «hace 6 días».

### 4. Snapshot vs pedido vivo

`rpc_record_admin_local_wait_resolution` hace `coalesce(snapshot.pickup_deadline_at, orders.dismantle_at)`.  
El comentario de la migración **316** decía «plazo siempre del pedido vivo»; el `coalesce` prioriza el snapshot (al revés).

### 5. Evidencia prod (lectura service key, 2026-12-15)

- Últimos ~60 días: **66** `local_wait_resolved`.
- **0** casos con notificación ≥2 días después de `pickup_timer_started_at`, o con `dismantle_at` ya pasado al crear el mensaje.
- Camino frecuente: timer y mensaje casi al mismo instante (todo estaba en espera; el primer ✓ arranca el timer y resuelve).
- El caso reportado encaja con el camino borde: **algún ✓ previo** (timer arranca) + espera Depósito larga → mensaje con plazo viejo / card en «Vencido».

## Qué pudo ver el staff

1. Chip/tooltip de la card: «Vencido» / «Venció el …» (pueden calcular ~6 días).
2. Mensaje de campana: «Tenés tiempo hasta **hoy** a las 15:00» con plazo ya caduco (texto engañoso).
3. Botón de mensaje de columna Vencido (otro copy: «El plazo … venció»), confusión con la campana.

## Fix aplicado

Migración `423_retiro_local_deadline_on_ready_message.sql` **en prod 2026-12-15**:

1. No iniciar timer con ítems `awaiting_apartado` / `waiting`; limpiar timer al marcar waiting.
2. Al armar `local_wait_resolved` retiro con confirmados: `fn_refresh_local_pickup_deadline_for_ready_message`.
3. Template: si días &lt; 0, omitir plazo (no «hoy»). Verificado post-apply: plazo −6 días → mensaje sin «hoy a las».
4. Preferir plazo vivo / refresco sobre snapshot.
5. NJ: paridad en `formatPickupDeadlineForMessage`; Confirmar aplica esperas antes que ✓ (pendiente merge/deploy NJ).

Credencial usada: access token Supabase CLI (Management API), sin imprimir valor.

## Verificación sugerida del caso puntual

Pedir nº de pedido o teléfono y mirar `admin_order_message_notifications.message` + `orders.dismantle_at` / `pickup_timer_started_at` / ítems waiting→picked.

## Rollback / riesgo

Sin cambio desplegado. Un fix del timer afecta stock reservado y columna Vencido: ensayar en staging/pedido de prueba.
