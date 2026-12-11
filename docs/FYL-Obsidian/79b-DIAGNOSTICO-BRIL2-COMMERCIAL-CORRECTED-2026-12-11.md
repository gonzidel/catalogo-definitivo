# Diagnóstico: producto con `commercial_corrected` (BRIL2)

Fecha: 2026-12-11. Solo lectura prod (`SUPABASE_SERVICE_KEY` de carpeta base). **No revertido.**

## Identificación

| Campo | Valor |
|---|---|
| Producto | **BRIL2** (`handle` bril2) |
| ID | `efced736-172d-4710-b6dc-91ab76b58d0b` |
| Status | `active` |
| `meli_enabled` | `false` |
| `size_chart_id` | `null` |
| Asignación | `684d3531-228e-4755-a190-f29d2280093b` |
| Perfil | **B** |
| `numbering_policy` | `commercial_corrected` |
| `suggested_shift` | **−1** |
| `assigned_at` | 2026-12-09 |
| Análisis | `3e351a80-138e-451f-bd01-f17eda020cf3` (`fitAnalyze@v1`) |

## Medición del análisis original

- Talle fábrica medido: **37**
- Base útil: **23,5 cm** (cerrado)
- Ref v1: 24,0 cm · desvío −0,5 · perfil B
- Con V2.2 (cerrado 37 @ 23,5): sigue clasificando **B** (rango 23,4–23,9)

## Talles actuales en inventario

`variant_sizes` por color (Lila, Rosa, Suela, Beige, Negro): **36, 37, 38, 39, 40, 41**  
→ La numeración de fábrica **no fue reescrita** en variantes.

## Equivalencias / etiquetas

`product_size_labels`: **vacío**  
→ La política `commercial_corrected` quedó marcada sin curva comercial persistida. Riesgo si algún día se habilita ML: el preflight exige labels.

## Pedidos / stock

Hay **movimientos de pedido** asociados a las variantes (muestra ≥32 `order_items` con talles de fábrica, p. ej. 37).  
No conviene renumerar variantes sin plan de equivalencias y pedidos históricos.

## Análisis: ¿cambiar solo `commercial_corrected` → `keep_original`?

**Conclusión: sí sería seguro** para el objetivo comercial (conservar numeración original, no completar etiquetas), **sin tocar inventario**.

### Qué haría el cambio (propuesto, no ejecutado)

Llamada a `rpc_admin_assign_product_fit` con:

- `product_id` = BRIL2
- `profile_code` = `B` (sin cambio)
- `numbering_policy` = `keep_original` (explícito)
- `suggested_shift` = se fuerza a **0** por regla SQL cuando la política es keep_original
- `allow_overwrite` = true
- `reason` = obligatorio (reasignación)

### Efectos

| Objeto | Efecto |
|---|---|
| `product_fit_assignments` | UPDATE: policy + shift 0; perfil B se mantiene |
| `product_fit_assignment_events` | Nuevo evento `reassigned` (histórico `assigned` se conserva) |
| `product_size_labels` | Sin cambio (ya vacío) |
| `variant_sizes` / SKU / QR | Sin cambio (siguen 36–41 fábrica) |
| Pedidos / `order_items` | Sin cambio |
| `products.size_chart_id` | Sin cambio (`null`; payload registra `size_chart_id_untouched`) |
| Análisis v1 vinculado | Se puede conservar `analysis_id` o no; no altera medidas históricas |

### Riesgos residuales

1. Configs reutilizables `fem-perfil-a/b` en prod aún tienen default histórico `commercial_corrected`. La UI con flag off **no** ofrece esa política; hay que seguir pasando `keep_original` explícito.
2. Si en el futuro se habilita el flag global sin revisar BRIL2, alguien podría volver a marcar corrección.
3. No hay labels que “deshacer”; el estado actual ya era inconsistente (policy corregida sin equivalencias).

### No ejecutar sin aprobación explícita del payload exacto.
