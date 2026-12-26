# WhatsApp: bajas y mensaje automático a clientas que dejaron de comprar — 2026-12-23

**Clasificación:** TÉCNICA VERIFICADA. **Aplicada en fyl-core el 24/12/2026 con `modo = 'off'`: ninguna clienta recibe mensajes.** `wa-dispatch` v31 desplegado el 24/12/2026.

Archivos: `supabase/canonical/429_wa_reactivacion_y_bajas.sql` (con `429_ROLLBACK_` y `_tests`), `431_wa_baja_texto_promociones.sql`, `432_wa_respuesta_pedir_por_whatsapp.sql` (con `432_ROLLBACK_` y `_tests`), `433_wa_reactivacion_solo_envios.sql`, `434_wa_consultas_sin_compra.sql` (con `434_ROLLBACK_` y `_tests`) y `supabase/functions/wa-dispatch/index.ts`.

## Reglas

NEGOCIO CONFIRMADO por el dueño el 23/12/2026:

- Primer mensaje a los 45 días de la última compra y uno último a los 105. Si compra, la cuenta empieza de nuevo.
- No se escribe a quien tiene un pedido abierto, conversó por WhatsApp en los últimos 15 días o pidió la baja.
- Firma Fati o Ani, según con quién habla la clienta.
- Si no entraron modelos nuevos en la semana, se espera.
- Sin otra promoción en 30 días. Si no respondió, 60 días.
- Tocar `No recibir promociones` o escribir BAJA registra la baja. El botón decía `No recibir más`; se cambió el 24/12/2026 por pedido del dueño y los dos textos se reconocen (431).
- Tocar `Pedir por WhatsApp` dispara en el momento una respuesta fija (una por promoción, a cualquier hora) y después sigue Fati o Ani, no el bot (432, decisión del 24/12/2026).
- Solo clientas con envío: Gran Resistencia queda afuera (`zona_local`, 433, 24/12/2026). Vale la ciudad de la ficha; si está vacía, la característica 362.
- Los mensajes salen a las 10:00, en horario de atención (24/12/2026).

EN EVALUACIÓN, elegido al programar y cambiable:

| Criterio | Valor |
| --- | --- |
| Espera después del día 45 o 105 si ese día no se pudo | 14 días (`ventana_dias`) |
| Devolución en los últimos 45 días | no se le escribe |
| Novedades mínimas de la semana | 2 de calzado y 2 de ropa (el texto nombra las dos) |
| Tope por día | 25 |
| Bot sin contestar en esos chats | 7 días desde el mensaje |
| Sin línea conocida o sin nombre de pila reconocible | no se le escribe |

## Cómo funciona

1. Lunes a viernes a las 9:50, `rpc_wa_cron_enqueue_reactivacion` pone los mensajes en `wa_outbox`. Saltea los feriados de `wa_ai_settings.closed_dates`.
2. `wa-notifications-dispatch`, que ya corre cada 15 minutos, llama a `wa-dispatch`: 20 mensajes a las 10:00 y el resto cada 15 minutos.
3. Antes de cada envío, `fn_wa_reactivacion_revisar` controla otra vez baja, pedido abierto, conversación nueva y que siga encendido.

- La compra se busca por teléfono: junta fichas repetidas y ventas de mostrador.
- `fn_wa_reactivacion_candidatas()` muestra a quién le tocaría hoy y por qué se excluye al resto. Es de solo lectura y sirve con el automático apagado.
- `wa_bajas` vale para las dos líneas y no frena los avisos de pedidos. Un administrador puede cargar una baja (`origen = 'manual'`) o revertirla con `activa = false`.
- `wa_settings.mode = 'off'` también frena esto. La lista blanca de `wa_settings` **no** se aplica: el interruptor es `wa_reactivacion_settings.modo`.
- Las promociones dejan de contar para el tope diario de avisos de pedidos (`wa_settings.daily_cap`).

## Medición de solo lectura (23/12/2026)

En las dos ventanas de hoy había 116 clientas: 85 recibirían mensaje (44 el primero, 41 el último) y 31 quedarían afuera, entre ellas 12 sin línea conocida y 8 sin nombre reconocible. La consulta tardó 17 segundos.

## CONTRADICCIÓN encontrada

- `wa-dispatch` desplegado (v29) no estaba en el repo: faltaban los avisos de Mercado Libre y el reclamo atómico (394/397). Este cambio parte de la versión desplegada.
- El bot `wa-ai-shadow` y `crm-segment-sync` están desplegados y su código no está en `nj-main`.

## Activación (cada paso requiere autorización)

1. HECHO (23/12). Desplegar `wa-dispatch`. Va primero: la versión anterior no manda `{{nombre}}` ni revisa bajas.
2. HECHO (24/12, la ejecutó el dueño en el SQL Editor; no figura en el historial de migraciones de Supabase). Aplicar 429. Desde ahí se registran bajas; no se envía nada.
3. En YCloud, confirmar que el webhook incluya `whatsapp.user.preferences` y `contact.unsubscribe.created`. Nunca llegó ninguno de esos eventos.
4. EN CURSO (24/12: mensajes y baja verificados; falta el bot en vivo fuera de horario). Cargar el número propio en `telefonos_prueba` y ejecutar `rpc_wa_reactivacion_prueba` para cada línea. Comprobar que llegue el nombre, que la baja aparezca en `wa_bajas` y que el bot no conteste.
5. Enviar y medir el piloto.
6. Apagar el Journey "Cliente inactivo" de YCloud y poner `modo = 'live'`.

## Resultado de la prueba (24/12/2026)

- YCloud aceptó `parameter_name`: los dos mensajes figuran entregados. Costo informado: US$ 0,0618 cada uno.
- Los botones llegan como `type: "button"`. La baja quedó en `wa_bajas` y bloqueó las dos líneas; el chat quedó fuera de `rpc_wa_ai_pending_turns`.

## Consultas sin compra (434, 24/12/2026)

Aplicada en producción. Tanda autorizada por el dueño (24/12/2026): 28 al 30/12, 40 por día. En producción el cron `wa-consultas-enqueue` quedó en `55 12 28-30 12 *` y `wa-consultas-apagar` pone `consultas_modo = 'off'` el 31/12 a las 0:00. Dejarla automática (cron original `55 12 * * 1-5`) requiere otra autorización.

- A quién: preguntó por producto o condiciones a la línea de Fati, última charla hace 15 a 60 días, sin ningún pedido ni compra de mostrador, fuera de Gran Resistencia. Tocar el botón del anuncio o solo saludar no cuenta como pregunta.
- Un mensaje por persona, plantilla `consulta_sin_compra_fati` (sin variables, aprobada por Meta el 24/12/2026), con los mismos tres botones y la misma respuesta fija de la 432.
- Encendido, vacía la lista acumulada empezando por las charlas más recientes y después sigue con las que cumplen 15 días. Encola 9:55 de lunes a viernes; tope de 40 promociones por día contando las de clientas.
- Por qué 15 días: de 183 compradoras nuevas de los últimos 80 días, solo 6 compraron después de un silencio de 15 días o más.
- La clasificación es por palabras y es aproximada. Ver a quién le tocaría: `select motivo_exclusion, count(*) from fn_wa_consultas_candidatas() group by 1;` (24/12: 318 para enviar).
- El texto dice "desde 1 producto": si cambia el mínimo, hay que editar la plantilla y el `preview_text` de la función.
- Apagar: `update wa_reactivacion_settings set consultas_modo = 'off';`

## Pendiente de confirmar en la prueba

- Las respuestas automáticas propias de la app WhatsApp Business pueden dispararse cuando la clienta contesta; no pasan por este código.
- Un envío rechazado (por ejemplo, por falta de saldo en YCloud) no se reintenta en ese ciclo.
