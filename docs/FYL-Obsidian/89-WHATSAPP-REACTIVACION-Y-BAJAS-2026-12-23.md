# WhatsApp: bajas y mensaje automático a clientas que dejaron de comprar — 2026-12-23

**Clasificación:** TÉCNICA VERIFICADA en base de prueba. **No aplicada en producción. Nace apagada.**

Archivos: `supabase/canonical/429_wa_reactivacion_y_bajas.sql` (con `429_ROLLBACK_` y `_tests`) y `supabase/functions/wa-dispatch/index.ts`.

## Reglas

NEGOCIO CONFIRMADO por el dueño el 23/12/2026:

- Primer mensaje a los 45 días de la última compra y uno último a los 105. Si compra, la cuenta empieza de nuevo.
- No se escribe a quien tiene un pedido abierto, conversó por WhatsApp en los últimos 15 días o pidió la baja.
- Firma Fati o Ani, según con quién habla la clienta.
- Si no entraron modelos nuevos en la semana, se espera.
- Sin otra promoción en 30 días. Si no respondió, 60 días.
- Tocar `No recibir más` o escribir BAJA registra la baja.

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

1. Lunes a viernes a las 9:05, `rpc_wa_cron_enqueue_reactivacion` pone los mensajes en `wa_outbox`. Saltea los feriados de `wa_ai_settings.closed_dates`.
2. `wa-notifications-dispatch`, que ya corre cada 15 minutos, llama a `wa-dispatch`.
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

1. Desplegar `wa-dispatch`. Va primero: la versión anterior no manda `{{nombre}}` ni revisa bajas.
2. Aplicar 429. Desde ahí se registran bajas; no se envía nada.
3. En YCloud, confirmar que el webhook incluya `whatsapp.user.preferences` y `contact.unsubscribe.created`. Nunca llegó ninguno de esos eventos.
4. Cargar el número propio en `telefonos_prueba` y ejecutar `rpc_wa_reactivacion_prueba` para cada línea. Comprobar que llegue el nombre, que `No recibir más` aparezca en `wa_bajas` y que el bot no conteste.
5. Enviar y medir el piloto.
6. Apagar el Journey "Cliente inactivo" de YCloud y poner `modo = 'live'`.

## Pendiente de confirmar en la prueba

- YCloud: que acepte `parameter_name`. Es el formato documentado por Meta; no se encontró en la documentación de YCloud.
- El formato real del botón `No recibir más`: está hecho según la documentación, todavía no llegó ninguno.
- Las respuestas automáticas propias de la app WhatsApp Business pueden dispararse cuando la clienta contesta; no pasan por este código.
- Un envío rechazado (por ejemplo, por falta de saldo en YCloud) no se reintenta en ese ciclo.
