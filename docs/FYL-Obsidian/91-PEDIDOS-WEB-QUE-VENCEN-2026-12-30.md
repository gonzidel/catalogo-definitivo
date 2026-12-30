# Pedidos web que vencen: cierre en gracia, motivos y avisos (2026-12-30)

Estado: **preparado y probado en local. Nada aplicado ni publicado.** Cada paso de abajo necesita el OK de Gonzalo.

## Qué cambia

- **438**: se puede cerrar hasta el mediodía del día hábil siguiente al último aviso (vence martes, avisa miércoles, límite jueves 12:00). Con las 24 h de antes, quien contestaba después de las 17 ya no llegaba. Vale para todos los pedidos con envío, también los cargados por el equipo. Además: el retiro común con cierre pedido no vence solo; 1/1/2027 feriado (corre también los pedidos abiertos); desarmar con motivo.
- **439**: dos avisos de WhatsApp, con interruptor propio `wa_pedidos_web_settings.modo` (`off` de fábrica).
- **NJ**: "Cerrar pedido" en la columna Vencido mientras la base lo permita, campana desde el mínimo vigente (hoy 1) y motivo obligatorio al desarmar.
- **wa-dispatch**: parte de la versión 32 (la de producción) y revisa el pedido justo antes de enviar.

El panel anterior (`admin/`) no cambia: cierra en gracia por la misma RPC, pero sigue desarmando sin motivo.

## Avisos

Pedidos hechos por la clienta (`source = 'customer'`) con envío, desde 1 producto. Un mensaje por teléfono y por día. No sale si ya pidió cerrar, tiene productos en espera, pidió la baja o el equipo le escribió en las últimas 24 h. Sin línea asignada va por Fati.

| Plantilla (`_fati` y `_ani`) | Cuándo, desde las 10:00 | Texto |
|---|---|---|
| `pedido_por_vencer` | Último día hábil antes del plazo | Elegido por Gonzalo (30/12) |
| `pedido_en_gracia` | Primera mañana de atención después del plazo (lunes a sábado, no feriado) | Le gustó a Gonzalo (30/12) |
| `pedido_en_gracia_final` | Igual, si ya usó su única prórroga de 24 h | Le gustó a Gonzalo (30/12) |

Los textos están en `fn_wa_pedidos_web_texto`. Los de Ani son la versión en usted de los de Fati. Categoría Utility, idioma es_AR (Meta puede reclasificar la primera como Marketing por el tono). Variables `{{nombre}}` en todas y `{{dia}}` ("mañana" o "el lunes") solo en la primera. Botón de URL fija "Ver mi pedido" a `https://www.fylmoda.com.ar/nj/dashboard?tab=active-order`.

**Criterio operativo sin confirmar:** no desarmar el pedido hasta la mañana siguiente al segundo aviso.

## Respuestas fuera de horario

Las contesta el bot, que se prepara aparte (su código no está en este repositorio). Consulta `fn_wa_aviso_pedido_vigente(telefono)`. Publicado en la versión 46 del bot (30/12). Las decisiones de la clienta quedan solo en el chat: hay que mirarlo antes de desarmar. Empezar en modo prueba y contestar después de las 17 para ver cómo las interpreta.

## Orden de publicación

1. Migración 438. Compatible con el NJ publicado.
2. NJ, siguiendo `docs/15_PRODUCCION_NJ_ACTUAL.md`. Va después de 438: el botón Desarmar llama a `rpc_admin_dismantle_order`.
3. Migración 439 (queda apagada).
4. `wa-dispatch`. Va después de 439.
5. Seis plantillas (tres por línea), con los textos aprobados por Gonzalo, y espera de la aprobación de Meta. Bot publicado.
6. `modo = 'prueba'` con el teléfono de Gonzalo en `telefonos_prueba`.
7. `modo = 'live'`.

Frenar los avisos: `UPDATE public.wa_pedidos_web_settings SET modo = 'off' WHERE id;`

## Pruebas

`supabase/canonical/438_439_pedidos_web_tests.sql`, solo en una base local (muta). En la prueba local `rpc_cancel_order_full` y el envío a YCloud estaban simulados. `lib/orders/board-scope.test.ts` tiene 2 fallas anteriores a esta rama.
