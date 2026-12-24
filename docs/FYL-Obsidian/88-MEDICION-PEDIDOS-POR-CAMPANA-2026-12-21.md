# Medición de pedidos por campaña publicitaria — 2026-12-21

**Clasificación:** TÉCNICA VERIFICADA. **SQL 428 aplicado en fyl-core el 2026-12-23 (21:12 ART).** **Captura web publicada en `www` el 2026-12-23** (`dpl_9YJFot7nBTEmUdzZYYkv72s15Gy9`, `e49b536`). Falta confirmarla con un pedido real que llegue por un anuncio.

Rama `feat/medicion-campanas`, worktree `E:\PROYECTOS\fyl-medicion-campanas`, base `origin/nj-main` @ `136af5a`.

## Qué hace

El navegador guarda en `localStorage` (`fyl_attr_v1`) los parámetros `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `fbclid`, `gclid`, `gbraid` y `wbraid`.

- Una navegación sin esos parámetros conserva la campaña guardada, también durante el login con Google.
- Un clic publicitario posterior reemplaza la campaña guardada para los pedidos que se creen después.
- La atribución se envía con `fn_register_attribution` al haber sesión, al completar el perfil y antes de crear el pedido. La espera previa al checkout tiene un límite de 1,5 segundos. Si el envío falla, el pedido continúa.

La migración `supabase/canonical/428_order_campaign_measurement.sql`:

- agrega `gclid`, `gbraid` y `wbraid` a `customer_attribution`;
- cambia `fn_register_attribution` para guardar esos identificadores y actualizar la campaña cuando llega un clic publicitario nuevo;
- crea `order_attribution`, con una copia de la atribución por pedido web;
- copia la atribución al insertar un pedido con `orders.source = customer`;
- completa pedidos web que todavía no tienen copia si la atribución se guarda después del pedido y el pedido se creó desde el momento del clic;
- deja fuera de la copia los pedidos creados por administración;
- crea la vista `vw_campaign_order_measurement`, agrupada por origen del pedido, canal, fuente, medio y campaña.

La copia de un pedido ya guardado no cambia cuando después llega otro clic.

## Conteos de la vista

| Columna | Criterio |
| --- | --- |
| `pedidos_creados` | Todos los pedidos del grupo |
| `pedidos_cerrados` | `closed_at` informado o estado `closed` / `sent`, excluyendo `cancelled`, `expired` y `devolución` |
| `pedidos_con_pago_confirmado` | `payment_confirmed_at` informado, excluyendo `cancelled`, `expired` y `devolución` |
| `pedidos_cancelados_vencidos_o_devueltos` | Estados `cancelled`, `expired` y `devolución` |
| `pedidos_enviados` e `importe_pedidos_enviados` | `status = 'sent'` con `sent_at`. Es la **venta** según el dueño (23/12/2026: «cuando se cierra un pedido y se envía»). Las devoluciones conservan `sent_at` y no entran |

`order_source` separa pedidos web (`customer`) y pedidos de administración (`admin`).

`payment_confirmed_at` se informa como pago confirmado. ADS-M2 sigue pendiente: el negocio no confirmó que esa fecha sea la definición única de venta cobrada. Los pedidos con contra reembolso enviados pueden no tener esa fecha. `cod_manual_settlements` indica que una marca manual no cuenta como plata cobrada, por eso no se usa como cobro.

## Envío a Meta y Google

Esta implementación no envía eventos de compra a Meta Pixel, Meta CAPI ni Google Ads.

## Decisión anterior sobre consentimiento

**NEGOCIO CONFIRMADO, dueño, 2026-11-17:** no se incorpora el aviso de consentimiento por ahora. Por esa decisión quedaron apagadas la captura nueva de `gclid`, `gbraid`, `wbraid` y UTM, y el envío nuevo a Google. Está registrada en `docs/GOOGLE_ADS/ATRIBUCION_PEDIDOS_2026-11-17.md` de la rama `feat/ads-medicion-pedidos`.

El 2026-12-21 se pidió aplicar la propuesta de medición de la auditoría, que incluye guardar la campaña de cada pedido con UTM, fbclid y gclid. El código queda preparado en esta rama.

**NEGOCIO CONFIRMADO, dueño, 2026-12-23:** ante la pregunta «¿Autorizás capturar gclid y UTM en la web para medir ventas?» respondió «sí». Eso reemplaza la decisión del 17/11 **solo para capturar y guardar `gclid`, `gbraid`, `wbraid` y UTM en la base propia**. No autoriza enviar datos ni clientas a Google, Meta o TikTok, ni subir conversiones, ni cambiar el consentimiento. Aplicar `428` y publicar NJ se autorizaron aparte y se hicieron el 2026-12-23. Registro: `docs/GOOGLE_ADS/PLAN_ENERO_2027_Y_COORDINACION_2026-12-23.md`.

**Límite conocido:** la copia por pedido (`order_attribution`) cubre solo pedidos web. Los que carga el equipo, unos 3 de cada 4 enviados en los últimos 60 días, quedan sin copia y habría que unirlos por la clienta (`customer_attribution`, última campaña guardada).

**Migración 404:** el SQL de `customer_attribution` y `fn_register_attribution` ya estaba aplicado en producción pero no figuraba en `nj-main`. Se agregó `404_customer_attribution.sql` (con rollback) para que el repo lo documente. No hay que volver a aplicarlo.

## Verificación local

- `node` con PGlite: migración aplicada dos veces; Google reemplaza una visita directa; visita posterior sin campaña conserva Google; pedidos web copian la campaña; pedido de administración queda sin copia; pedido anterior conserva su campaña; atribución posterior completa el pedido creado después del clic; informe separa creados, cerrados, pago confirmado y cancelados; un fallo de atribución no impide insertar el pedido; rollback elimina los objetos nuevos y conserva `customer_attribution`. 13 comprobaciones correctas.
- Pruebas de captura del navegador: 5 correctas.
- `tsc --noEmit` en `nj`: correcto.

## Producción

Lectura de solo lectura con la clave de servicio de `E:\PROYECTOS\CATALOGO DEFINITIVO\backend\.env`:

- `customer_attribution` existe y tiene 0 filas; no tiene columna `gclid`.
- `fn_register_attribution` existe.
- `order_attribution` y `order_close_signals` no existen.
- `orders` tiene `source`, `status`, `created_at`, `closed_at`, `payment_confirmed_at` y `total_amount`.

No se ejecutó SQL de escritura, no hubo commit, push ni deploy.

## Corrección antes de aplicar (2026-12-23)

- **App instalada:** `nj/app/manifest.ts` abre siempre con `utm_source=app_android`. Contaba como campaña nueva y borraba la de Google o Meta. Se exceptúa en el navegador y en `fn_attribution_is_advertising`.
- **Tráfico orgánico etiquetado:** `utm_source=google&utm_medium=organic` (ficha de Google) quedaba como `paid_google`. Ahora `utm_medium=organic` da canal `organic`, salvo que haya `gclid`, `gbraid` o `wbraid`.
- **Aplicación:** el SQL va en una sola transacción con `lock_timeout` de 5 segundos.
- **Límite:** Facebook e Instagram agregan `fbclid` también a enlaces no pagos. Sin UTM, esas visitas quedan como `paid_meta`. Los anuncios y los enlaces propios tienen que llevar UTM.
- **Límite:** la campaña guardada no vence. `attribution_seen_at` permite filtrar por antigüedad, pero la vista no lo hace.

## Aplicación en producción

Aplicada el 2026-12-23 con autorización del dueño, desde `nj-main` @ `e49b536`. No hay que volver a aplicarla.

Verificado después: columnas, RLS, permisos, los dos triggers activos y la vista con los 9.790 pedidos. No se creó un pedido de prueba.

- Objetos afectados: `customer_attribution`, `fn_register_attribution`, `orders` (trigger nuevo), `order_attribution`, `vw_campaign_order_measurement`.
- Riesgo: medio. Cambia el comportamiento first-touch de `fn_register_attribution` y agrega triggers sobre la creación de pedidos. Los errores de atribución quedan capturados para no impedir crear pedidos.
- Rollback: `supabase/canonical/428_ROLLBACK_order_campaign_measurement.sql`. Restaura la función first-touch de la migración 404 y elimina la tabla, la vista, los triggers y las columnas de Google.
- Verificación posterior: `npm run check:prod-schema`, consultar columnas nuevas, crear un pedido de prueba solo si se autoriza, y revisar `vw_campaign_order_measurement`.

## Link de la bio de Instagram (SQL 430, 2026-12-24)

Instagram agrega `utm_source=ig`, `utm_medium=social`, `utm_content=link_in_bio` y `fbclid` al link de la bio. Con la 428 esas visitas quedaban como `paid_meta` e inflaban la pauta. La `430` cuenta `utm_medium=social` como `organic` y corrige la etiqueta de lo ya guardado. Un clic con `gclid` sigue siendo `paid_google`.

- **Aplicada** en fyl-core el 2026-12-24 con autorización del dueño. No repetir. Rollback: `430_ROLLBACK_attribution_social_organic.sql`.
- **Anuncios:** el clic pago de Meta observado llega con `utm_medium=paid` y el id de campaña. No usar `utm_medium=social` en anuncios.
- **Límite:** una visita desde la bio sigue contando como último toque y reemplaza la campaña anterior de la clienta.
- El número 429 está reservado por el PR #57.
