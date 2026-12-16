# 83 — SEDE / Pedidos no deben espejarse en `/retiro` por espera local

**Fecha:** 2026-12-16  
**Clasificación:** TÉCNICA VERIFICADA  
**Rama:** `fix/retiro-no-espejar-espera-pedidos`  
**Caso:** A60172 Clarisa Almada (San Bernardo / SEDE) — reportado como «a6172».

## Síntoma

Clientas de transporte **SEDE** (y otros envíos de Pedidos) aparecían en `/admin/retiro` «en vez de» `/admin/orders`.

## Causa

Diseño previo: un pedido de **Pedidos** con ítem en espera **Local** (`venta-publico`, «pregunta al local») también entraba al tablero Retiro vía:

- `fetchRetiroOrdersDirect` → pool de todos los `order_items.status = waiting`
- `orderBelongsOnKanban(local_pickup)` + `orderHasPedidosLocalWaiting`

A60172: `local_deferred_pickup=false`, sin `kanban_scope`; 2 ítems waiting con depósito `venta-publico` → listado en Retiro → Espera. En Pedidos sigue (inbox Fati), pero en Retiro se veía como si fuera de ese tablero.

## Fix

- Dejar de espejar Pedidos → Retiro por espera local.
- Mantener espejo Retiro → Pedidos solo para espera depósito de pedidos que **sí** son de Retiro.
- `fetchRetiroOrdersDirect` solo hidrata candidatos con señal real de local_pickup.

## Afectados en prod (lectura 2026-12-16, waiting + venta-publico sin señal Retiro)

| Pedido | Clienta | Transporte | Ciudad |
|---|---|---|---|
| A60172 | Clarisa Almada | SEDE | San Bernardo |
| A60162 | Ayelen Diaz | (sin) | Las Breñas |
| A60241 | Alicia Toledo | Retira Local (solo perfil) | Colonia Benitez |
| A60256 | Malena Stefania Salinas | (sin) | Los Juries |

2 pedidos más con waiting VP **sí** son de Retiro (señal explícita) — correctos.

## Verificación

- Esos 4 solo en `/orders` → Espera (no en `/retiro`).
- Pedidos con botón Local / `local_deferred_pickup` / espejo caja siguen en `/retiro`.
- Tests: `npx tsx --test lib/orders/board-scope.test.ts` → 10/10.

## Publicación

- Deploy: `dpl_8QN1xLYCeQCyWxCuQCoLUBDJxqvy` → promote a `www` 2026-12-16; smoke OK.
- PR: https://github.com/gonzidel/catalogo-definitivo/pull/43 (base `nj-main`, 1 commit) — **pendiente merge**.
