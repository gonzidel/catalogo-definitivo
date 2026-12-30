# Pedidos web que vencen: cierre en gracia, motivos y avisos (2026-12-30)

Estado: **preparado y probado en local. Nada aplicado ni publicado.** Cada paso de abajo necesita el OK de Gonzalo.

## Qué cambia

- **438**: se puede cerrar hasta 24 h después del plazo; el retiro común con cierre pedido no vence solo; 1/1/2027 feriado (corre también los pedidos abiertos); desarmar con motivo.
- **439**: dos avisos de WhatsApp, con interruptor propio `wa_pedidos_web_settings.modo` (`off` de fábrica).
- **NJ**: "Cerrar pedido" en la columna Vencido durante la gracia, campana desde el mínimo vigente (hoy 1) y motivo obligatorio al desarmar.
- **wa-dispatch**: parte de la versión 32 (la de producción) y revisa el pedido justo antes de enviar.

El panel anterior (`admin/`) no cambia: cierra en gracia por la misma RPC, pero sigue desarmando sin motivo.

## Avisos

Pedidos web (`source = 'customer'`) con envío, desde 1 producto. Un mensaje por teléfono y por día. No sale si ya pidió cerrar, tiene productos en espera, pidió la baja o el equipo le escribió en las últimas 24 h. Sin línea asignada va por Fati. Durante 2 días contesta la persona, no el bot.

| Aviso | Cuándo |
|---|---|
| `pedido_por_vencer` | Último día hábil antes del plazo, desde las 10:00 |
| `pedido_en_gracia` | Mañana siguiente al plazo, de lunes a sábado no feriado, desde las 9:00 |

Plantillas a cargar: `pedido_por_vencer_fati`, `pedido_por_vencer_ani`, `pedido_en_gracia_fati`, `pedido_en_gracia_ani`. Categoría Utility, idioma es_AR, variables con nombre `{{nombre}}` y `{{plazo}}`, botón de URL fija "Ver mi pedido" a `https://www.fylmoda.com.ar/nj/dashboard?tab=active-order`. El texto de cada una es el de `fn_wa_pedidos_web_texto`. Se dice "reservado" y no "apartado" porque puede faltar que el equipo lo aparte.

## Orden de publicación

1. Migración 438. Compatible con el NJ publicado.
2. NJ, siguiendo `docs/15_PRODUCCION_NJ_ACTUAL.md`. Va después de 438: el botón Desarmar llama a `rpc_admin_dismantle_order`.
3. Migración 439 (queda apagada).
4. `wa-dispatch`. Va después de 439.
5. Plantillas en las dos líneas y espera de la aprobación de Meta.
6. `modo = 'prueba'` con el teléfono de Gonzalo en `telefonos_prueba`.
7. `modo = 'live'`.

Frenar los avisos: `UPDATE public.wa_pedidos_web_settings SET modo = 'off' WHERE id;`

## Pruebas

`supabase/canonical/438_439_pedidos_web_tests.sql`, solo en una base local (muta). En la prueba local `rpc_cancel_order_full` y el envío a YCloud estaban simulados. `lib/orders/board-scope.test.ts` tiene 2 fallas anteriores a esta rama.
