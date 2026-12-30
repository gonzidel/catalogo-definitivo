# Aviso de "falso stock" — diseño

- Fecha: 2026-11-11
- Rama / worktree: `feat/aviso-falso-stock` en `E:\PROYECTOS\fyl-aviso-falso-stock` (base `origin/nj-main`)
- Estado: **SQL 409 aplicado en producción el 2026-11-11** (migración `20261111133459`). El código de NJ y del admin sigue sin deploy. El ✓ de `/retiro` no pregunta.
- **Actualización 2026-12-29:** el código del admin se perdió en el deploy del 26/11 y se recupera en `fix/admin-recuperar-aviso-falso-stock` (sin publicar). La pregunta ahora va después de imprimir el ticket y vaciar el carrito. La parte de NJ no está en esa rama.
- Relacionado: `feat/aviso-sin-stock-borrador` (aviso "¿Quitar el stock de la web?" al marcar ✕ en modo borrador). Es la otra cara del mismo problema: aquel corrige stock que **sobra** en el sistema; este detecta stock que **falta**.

## 1. Problema

Hoy el equipo trabaja pedidos de productos cuyo stock en el sistema es 0 (carga manual con `admin_confirmed_missing`, venta en `/public-sales`, ✓ "sí hay stock" en la campana de `/public-sales`). Cuando eso pasa hay dos posibilidades que el sistema no distingue:

1. Era la última unidad real. El stock 0 es correcto.
2. Quedan más unidades físicas. El stock del sistema está mal (**falso stock**: el sistema dice 0 y hay).

Si queda más, el catálogo web sigue mostrando "sin stock" y se pierden ventas, y nadie se entera. Hay que preguntarlo en el momento, cuando la persona tiene el producto en la mano.

## 2. Qué se decidió (confirmado por el usuario)

- Aparece una pregunta cuando se trabaja una unidad de un talle que **queda en stock 0** después de la operación.
- Respuestas: **"Es la última"**, **"Hay más: ¿cuántas?"** (se suma esa cantidad, sin contar la unidad recién tomada) y **"Dar aviso"** (alguien debe revisar el stock).
- "Dar aviso" **no corrige nada**: crea un aviso en un módulo nuevo de `/admin`. El stock se corrige desde `/stock`. El módulo es solo informativo y tiene un único botón **"Listo"**.
- El aviso **no va en la campana de notificaciones**. Solo en el módulo nuevo.
- Superficies donde aparece la pregunta:
  - NJ `/orders`: al guardar productos agregados a un pedido con stock 0.
  - NJ `/retiro`: igual que `/orders`. El ✓ "sí hay stock" de Retiro **no** pregunta (descartado el 2026-11-11, ver 6.1).
  - Módulo PAU (`admin/pau.js`).
  - `/public-sales`: al agregar un producto sin stock, y al marcar ✓ "sí hay stock" en la campana de esa pantalla cuando el talle queda en 0.
- Disparo del ✓: **después de confirmar**, si el stock del sistema termina en 0 (`after_zero`).
- Depósito al que se suma en "Hay más": `general` en orders/retiro/PAU, `venta-publico` en `/public-sales`.

## 3. Comportamiento

### 3.1 Cuándo se pregunta

Se pregunta por cada par `(variant_id, size)` si, **una vez completada la operación principal**:

- el stock vendible actual del talle es 0 (`greatest(sum(coalesce(stock_qty,0)),0)` sobre `variant_size_warehouse_stock`), y
- **no hay un aviso abierto** para ese talle, y
- **no se respondió ya** en este "episodio de stock 0": no existe una respuesta posterior al último momento en que el talle tuvo stock positivo (según `stock_ledger`).

El "episodio" evita repetir la pregunta en cada pedido mientras el talle siga en 0 y alguien ya contestó. Si el talle vuelve a tener stock y otra vez llega a 0, se pregunta de nuevo.

La decisión la toma el servidor (RPC `rpc_false_stock_check`), no el cliente. Si hay varios talles en la misma operación, se pregunta uno por uno, en el orden de la operación.

### 3.2 Respuestas

| Respuesta | Qué hace | Registro |
| --- | --- | --- |
| Es la última | Nada sobre el stock. | Fila `answer='last'` (cierra el episodio). |
| Hay más → N | Suma `N` unidades al talle en el depósito de la superficie. `N` entero entre 1 y 9999. Es **relativo** (no pisa), con lock de fila. | Fila `answer='more'`, `qty_added=N`, y movimiento en `stock_history`/`stock_ledger`. |
| Dar aviso | No toca stock. Crea o refuerza un aviso abierto. | Fila `answer='alert'`, `alert_status='open'`. |

Cerrar la pregunta sin responder (✕, tocar afuera) **no registra nada**: se vuelve a preguntar la próxima vez. La operación principal nunca se bloquea ni se revierte por esta pregunta.

El texto de "Hay más" aclara: *"Sin contar la unidad que acabás de tomar."*

### 3.3 Aviso en `/admin`

- Tarjeta nueva en el menú de `admin/index.html` ("Falso stock") que lleva a `admin/falso-stock.html`.
- Lista de avisos abiertos, el más reciente arriba. Cada fila: **producto**, **color**, **talle**, quién avisó, cuándo, desde dónde (Orders / Retiro / PAU / Venta público) y cuántas veces se avisó.
- Texto de la fila: *"{producto} en {color}, talle {talle}, está con falso stock. Por favor corregir."*
- Un único botón por fila: **Listo**. Marca el aviso como resuelto. No corrige stock ni abre `/stock` automáticamente (puede haber un enlace de texto a `/stock`, sin acción).
- Pestaña/filtro secundario "Resueltos" (solo lectura) para ver el historial.
- Si ya hay un aviso abierto para el mismo talle, un nuevo "Dar aviso" no crea otra fila: incrementa `report_count` y actualiza `last_reported_at`.

## 4. Datos

Una sola tabla nueva, `public.stock_false_stock_reports`:

| Columna | Tipo | Nota |
| --- | --- | --- |
| `id` | `uuid` PK `gen_random_uuid()` | |
| `variant_id` | `uuid` NOT NULL, FK `product_variants(id)` | |
| `size` | `text` NOT NULL | normalizado con `fn_norm_size` |
| `answer` | `text` NOT NULL, CHECK in (`last`,`more`,`alert`) | |
| `qty_added` | `integer` NULL, CHECK `>0` si `answer='more'` | |
| `origin` | `text` NOT NULL, CHECK in (`orders`,`retiro`,`pau`,`public_sales`) | |
| `origin_ref` | `text` NULL | pedido / venta que disparó la pregunta |
| `warehouse_id` | `uuid` NULL | solo en `more` |
| `reported_by` | `uuid` NOT NULL | `auth.uid()` |
| `created_at` | `timestamptz` NOT NULL default `now()` | |
| `alert_status` | `text` NULL, CHECK in (`open`,`done`) | solo cuando `answer='alert'` |
| `report_count` | `integer` NOT NULL default 1 | |
| `last_reported_at` | `timestamptz` NULL | |
| `resolved_by` / `resolved_at` | `uuid` / `timestamptz` NULL | |
| `operation_id` | `text` NULL, índice único parcial | idempotencia |

Índices:

- único parcial `(variant_id, size)` donde `answer='alert' and alert_status='open'` (un aviso abierto por talle);
- `(variant_id, size, created_at desc)` para el cálculo de episodio;
- `(alert_status, last_reported_at desc)` para el listado.

Seguridad (regla de producción FYL, tabla nueva en `public`):

- `ENABLE ROW LEVEL SECURITY` y **sin políticas** para `anon`/`authenticated`: la tabla solo se toca vía RPC `SECURITY DEFINER`.
- `GRANT` explícito en la misma migración **solo a `service_role`**. Ni `anon` ni `authenticated` tienen acceso directo (tabla de uso interno de admin, mínimo privilegio).
- Cada RPC: `REVOKE ALL ... FROM PUBLIC, anon` y `GRANT EXECUTE ... TO authenticated`, con guard `fyl_require_admin_or_internal()` al inicio y `SET search_path`.

Precedente de patrón: `306_admin_local_cannot_separate_alert` (alerta administrativa sin campana).

## 5. RPCs

Todas `SECURITY DEFINER`, solo admin.

1. `rpc_false_stock_check(p_items jsonb) returns jsonb`
   - Entrada: `[{variant_id, size}]`. Salida: los pares que **hay que preguntar**, con `product_name`, `color`, `size`. Solo lectura.
   - Aplica 3.1. Si falla, el cliente no pregunta y sigue (no bloquea).
2. `rpc_false_stock_answer(p_variant_id uuid, p_size text, p_answer text, p_qty integer, p_origin text, p_origin_ref text, p_operation_id text) returns jsonb`
   - Valida `p_answer`, `p_origin`, y `p_qty` (1–9999 si `more`).
   - Revalida 3.1 dentro de la transacción (otro admin pudo responder o el stock pudo cambiar). Si ya no corresponde, devuelve `{status:'noop'}` sin error.
   - `more`: `SELECT ... FOR UPDATE` de la fila de `variant_size_warehouse_stock` del depósito según `p_origin` (`general`; `venta-publico` si `public_sales`), la crea si no existe, suma `p_qty` y recalcula las capas derivadas **por el mismo camino que ya usa el sistema** (reutilizar la función/trigger existente, no escribir las capas derivadas a mano). Registra con `log_stock_change(..., 'adjustment', before, after, ..., notes)` (valor ya usado en `stock_history`; la nota dice "falso stock: hay más (origen X)"). No se agrega un `change_type` nuevo.
   - `alert`: inserta o refuerza el aviso abierto (índice único parcial).
   - Idempotente por `p_operation_id` (mismo patrón que `rpc_operations_*`).
3. `rpc_false_stock_list_alerts(p_status text default 'open') returns jsonb`: producto, color, talle, origen, quién avisó, fechas, `report_count`.
4. `rpc_false_stock_resolve_alert(p_alert_id uuid) returns jsonb`: pasa a `done`, guarda `resolved_by/at`. No toca stock. Idempotente.

Reglas de stock respetadas: no se tocan capas derivadas fuera de RPC; `null ≠ 0`; trazabilidad en `stock_history`/`stock_ledger`; la fuente de verdad sigue siendo `variant_size_warehouse_stock`.

## 6. Superficies (puntos de enganche)

Comparten el mismo contrato: tras el éxito de la operación principal, `rpc_false_stock_check` → pregunta → `rpc_false_stock_answer`.

| Superficie | Disparo | Dónde engancha | Depósito "Hay más" |
| --- | --- | --- | --- |
| NJ `/orders` | Guardar productos agregados (`admin_confirmed_missing`) | `nj/components/orders/OrderCreateModal.tsx` (~299-308) y `OrderEditModal.tsx` (~160-172), tras `addItemsToExistingOrder` | `general` |
| NJ `/retiro` | Igual que arriba | mismos componentes (tablero local) | `general` |
| PAU | Agregar producto a pedido con stock 0 | `admin/pau.js` (~1585-1611, 1213, 1281), usando un helper vanilla compartido | `general` |
| `/public-sales` | Agregar producto sin stock | `admin/public-sales.js`, tras confirmar la venta con el producto sin stock (modal ~6089-6137, flujo ~6353) | `venta-publico` |
| `/public-sales` | ✓ en la campana | `admin/public-sales.js` (~1312, `rpc_mark_order_items_picked`) | `venta-publico` |

Componentes nuevos:

- NJ: `nj/components/orders/FalseStockPrompt.tsx` (modal portal, mismo estilo que `ZeroStockPrompt.tsx`) + un helper puro en `nj/lib/orders/` con la lógica de cola de preguntas (testeable con `node:test`).
- Admin vanilla: `admin/false-stock-prompt.js` (helper compartido por PAU y `/public-sales`, sin frameworks) y `admin/falso-stock.html` + `admin/falso-stock.js` para el módulo.
- Mobile-first (360–430 px): modal chico, tres botones grandes y separados, el campo de cantidad con teclado numérico, sin pasos extra. "Es la última" es la opción visualmente primaria porque es el caso común.

### 6.1 Decisión: el ✓ en `/retiro` queda fuera

El usuario descartó la pregunta al marcar ✓ "sí hay stock" en `/retiro` (2026-11-11): no es necesaria. Eso también elimina el problema del retiro diferido, donde `rpc_mark_order_items_picked` → `fn_commit_deferred_order_item_stock` falla con *"Stock insuficiente para apartar este ítem"* cuando el talle está en 0. No se toca ese flujo ni esa regla de stock.

`/retiro` conserva solo la pregunta al guardar productos agregados (mismos componentes que `/orders`). El ✓ de la campana de `/public-sales` sigue incluido (ver sección 6).

## 7. Errores y casos borde

- `rpc_false_stock_check` falla o tarda: se omite la pregunta (la operación principal ya terminó). No se reintenta en bucle.
- Dos admins responden a la vez: el segundo recibe `noop`.
- Producto/talle borrado entre check y answer: error controlado, se muestra mensaje y se sigue.
- "Hay más" con cantidad inválida: validación en cliente y en RPC.
- Pedido cancelado después de responder "Hay más": el stock sumado queda (era un conteo físico real); no se revierte.
- Talles con stock placeholder (≥500, 991/999): nunca llegan a 0 por este flujo; sin cambios.
- Varios ítems del mismo talle en una operación: una sola pregunta por `(variant_id, size)`.

## 8. Pruebas

- SQL (`supabase/canonical/NNN_*_tests.sql`, con fixtures y transacción con rollback, nunca sobre datos reales): episodio (pregunta / no pregunta), único aviso abierto, `more` relativo con lock, depósito correcto por origen, idempotencia, permisos (anon/authenticated sin acceso directo; no-admin rechazado).
- Unitarias NJ (`npx --yes tsx --test`): cola de preguntas y normalización de talle; `npx tsc --noEmit` en `nj/`.
- Verificación manual por superficie en staging/preview, con un producto de prueba.
- Antes de producción: `get_advisors` (security) sobre la tabla y las RPC nuevas.

## 9. Etapas, despliegue y pendientes

Cada etapa se puede desplegar sola; el backend va primero.

1. **Backend** (tabla, GRANT/RLS, 4 RPC, tests). SQL de producción: mostrar el SQL exacto, riesgo, rollback y verificación, y **esperar aprobación explícita**. Rollback: `DROP FUNCTION` de las 4 RPC y `DROP TABLE stock_false_stock_reports` (solo datos de avisos; no toca stock salvo las filas `more` ya aplicadas, que quedan en `stock_history`).
2. **Módulo `/admin` "Falso stock"** (Firebase hosting, autorización explícita).
3. **NJ `/orders` y `/retiro`** (solo guardado de productos agregados). Deploy NJ por Vercel (`--skip-domain` → smoke → promote), autorización explícita.
4. **PAU** con helper compartido.
5. **`/public-sales`** (venta + campana ✓).

Pendientes de decisión / verificación:

- Número de migración: producción ya aplicó hasta la 408 (más la 405 de WhatsApp). Elegir el siguiente libre ≥ 409 al implementar, revisando también otros worktrees y ramas.
- Orden de despliegue entre admin (Firebase) y NJ: ambos pueden ir sin depender entre sí una vez aplicado el backend.
- Orden en cola de preguntas cuando una operación tiene varios talles en 0.
- Fuera de alcance: campana, corrección automática de stock, páginas legacy de pedidos (`admin/order-creator.js`, `orders-ops.js`) y cualquier cambio a reglas de stock de checkout.

## 10. Documentación a actualizar al implementar

- `docs/FYL-Obsidian/46-NJ-KANBAN-PEDIDOS-ADMIN-2026-07-15.md` (flujo de /orders y /retiro).
- Nota de stock correspondiente en `docs/FYL-Obsidian/` y `docs/12_PENDIENTES.md`.
- Clasificar la regla como **NEGOCIO CONFIRMADO** (decisión del usuario en esta conversación) una vez implementada.
