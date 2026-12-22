# Retiro: A59969 desapareció por JSON con espacios (2026-12-22)

## Problema

Maria Elena Diaz, pedido **A59969**. Se pasó de `/admin/orders` a `/admin/retiro` a las 09:14 ART. A las 09:17 se agregaron H04, J5 y el extra joy, y después el pedido dejó de verse en Retiro.

El pedido seguía con `kanban_scope: local_pickup` y `retiro_origin: moved_from_orders`.

## Causa

Al agregar productos, `rpc_admin_add_order_items_atomic` guarda `notes = v_notes::text`. Postgres escribe el JSON con espacio después de `:`.

`fetchLocalPickupCandidateIds` buscaba solo la forma compacta:

- `"kanban_scope":"local_pickup"`
- `"retiro_origin":"`

Con el espacio no coincidía. El pedido tampoco volvía a Pedidos porque seguía marcado como Retiro.

## Fix de código

Rama `fix/retiro-notes-json-espacios`, commit `7885d3a`.

`RETIRO_NOTES_ILIKE_PATTERNS` incluye cada señal compacta y con espacio. La membresía final sigue en `filterOrdersByBoardScope`.

Verificación: tests 17/17 y `npm run check:retiro-board` OK.

## Borrado de A59969

Autorizado por el dueño el 2026-12-22: el pedido ya se había vuelto a armar como venta **#fylA15347** (09:33 ART, $117.600, 10 ítems, extra joy $2.900). Diferencia: A59969 tenía J5 Negro 31; la venta tiene J5 Azul 25.

Se ejecutó como super_admin:

```sql
select public.rpc_cancel_order_full('4e9df806-3137-4f11-8f12-5eabd2cd0b1a');
```

Resultado: `order_deleted: true`, 10 ítems picked removidos. A59969 y sus ítems ya no existen. La venta #fylA15347 sigue vigente.

Stock general devuelto, +1 en cada uno:

| Producto | Antes | Después |
|---|---:|---:|
| BOL2 Var02 Unico | 0 | 1 |
| BA5 Negro 40 | 0 | 1 |
| P32 Natural 38 | 0 | 1 |
| GAT Gris 36 | 0 | 1 |
| GAT Rojo 36 | 1 | 2 |
| B220 Bordo 40 | 5 | 6 |
| B220 Bordo 38 | 7 | 8 |
| H04 Negro 40 | 0 | 1 |
| J5 Negro 31 | 0 | 1 |

Credencial: sesión de super_admin generada con la clave de servicio de la carpeta base. No se imprimieron claves.

Rollback: no automático. Habría que recrear el pedido y volver a descontar esas unidades.

## Pendiente

A57562 (Rosana Karina Gomez), `expired`, tiene el mismo JSON espaciado. El arreglo lo vuelve a incluir en la consulta de candidatos cuando se publique.
