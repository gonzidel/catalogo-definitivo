# Sent-orders — extras/descuento y promos en reimpresión (2026-12-17)

## Problema

En `admin/sent-orders.html`, al editar un pedido enviado para reimprimir:

1. **Envío / descuento / extras** del modal no se podían guardar solos: el front lo permitía, pero `rpc_admin_add_order_items_atomic` exigía `items` no vacío.
2. Faltaba la UI de **extra especial** (sí estaba en `orders.html`).
3. **Ticket y rótulo** no restaban promos 2x1/2xMonto (Cerrados sí). Además, editar un `sent` recalculaba `total_amount` **sin** promo; el trigger canónico de 377 solo corría en `active`/`closing_soon`/`closed`.

## Fix

| Pieza | Cambio |
|-------|--------|
| `423_sent_orders_notes_extras_and_promo_total.sql` | RPC acepta solo `notes_extras`; total vía `fn_order_canonical_total`; trigger incluye `sent` |
| `admin/sent-orders.html` | UI Extra Especial |
| `admin/sent-orders.js` | Recalcula monto de rótulo/ticket con promos (fecha del envío) |
| `admin/order-creator.js` | Botón “Guardar valores extra” al editar sin ítems nuevos |
| `admin/closed-orders.js` | Ver/imprimir **lista guardada** (hoja de ruta SEDE/etc.) recalcula totales en vivo; antes usaba `orders_data` congelado |

## Verificación

1. Aplicar 423 en prod **solo con OK**.
2. Pedido `sent` con promo 2x → reimprimir ticket/rótulo → total con descuento.
3. Editar enviado: solo Envío $4000 → guarda sin agregar producto; total sube.
4. Extra especial por nombre/monto → entra como ítem sin `variant_id`.
5. Lista guardada SEDE/transporte → Ver / Imprimir hoja de ruta muestra el total corregido (no el snapshot viejo). Publicado admin `11d9c23` (2026-12-17); smoke OK.

## Rollback

`423_ROLLBACK_sent_orders_notes_extras_and_promo_total.sql` (RPC 374 + trigger 377).

## Riesgo

Medio-bajo. Cambia total de pedidos `sent` al editarlos (corrige promo). No toca checkout ni stock si solo hay `notes_extras`.
