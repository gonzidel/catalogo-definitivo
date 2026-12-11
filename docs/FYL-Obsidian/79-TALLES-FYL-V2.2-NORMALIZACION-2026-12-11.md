# Sistema de talles FYL V2.2 — normalización dimensional (2026-12-11)

Clasificación: **EN EVALUACIÓN** (estándar comercial interno; holguras experimentales).  
Motor: `fitAnalyze@v2.2` en `admin/fit-analyzer-engine.js`.  
**Mercado Libre: sin cambios** — no se tocaron `size_charts` activas, productos asociados ni publicaciones.

Handoffs de origen (históricos, con inconsistencias corregidas abajo):

- `docs/FYL_FIT_INVESTIGACION.md`
- `docs/FYL_FIT_CURSOR_FASE_TABLAS.md`

## Decisión de producto

- Conservar numeración de fábrica en nuevos productos.
- A–D = compatibilidad dimensional, no orden de renumeración.
- `FIT_COMMERCIAL_CORRECTION_ENABLED = false` (código de corrección se conserva, no se amplía).
- Fuera de alcance: PDP/NJ, inventario, variantes, SKU, QR, publicaciones ML, recomendaciones cliente.

## Configuración central (única fuente)

| Parámetro | Valor |
|---|---|
| Motor | `fitAnalyze@v2.2` |
| Talle base | 35 |
| Pie base | 22,0 cm (220 mm) |
| Paso | 2/3 cm |
| Holgura cerrado | 1,0 cm (10 mm) |
| Holgura abierto | 1,4 cm (14 mm) |
| Tolerancia / ancho de banda | 1/3 cm (vía offset racional) |
| Advertencia cerca de límite | 0,1 cm (1 mm) |
| Precisión de ingreso | 1 mm |
| Perfiles | A−2 B−1 C0 D+1 |

Fórmula de offset (mm enteros):

```
numerator = 3 * (baseMm - allowanceMm - 220) - 20 * (factorySize - 35)
offset = floor((numerator + 10) / 20)
```

Offset −2/−1/0/+1 → A/B/C/D; resto → REVIEW.

`FOOT_LENGTH_BY_PROFILE`, `USEFUL_RANGES_*` y seeds se **generan** desde esta config (ya no hay tres tablas estáticas independientes).

## Rangos vs fórmula (resolución)

La auditoría Fase 0 detectó que `floor((pie−C)/(2/3)+0.5)` clasificaba mal los empates −2,5 (cerrado 39/24,0 y 36/22,0 → REVIEW).  
Con la fórmula racional en mm ambos quedan en **A** con advertencia de límite inferior.  
Rangos mostrados: extremos inclusivos discretos a 1 mm; modelo continuo: inferior inclusivo / superior exclusivo. Sin contradicción si se generan con el mismo clasificador.

## Equivalencias nominales

Selector opcional ARG / EUR / BRA / USA / Desconocida.  
Patrones orientativos: EUR→FYL −1 (perfil B), BRA→FYL +1 (perfil D). USA sin desplazamiento fijo.  
No aplican segunda corrección al perfil dimensional.  
Caso sandalia EUR 37 / 22,5 abierto: dimensional REVIEW + nominal B + discrepancia documentada.

## Qué no se modificó en producción

- Las 4 `size_charts` y 29 productos asociados.
- Las 7 `product_fit_assignments`.
- Ninguna migración, merge ni deploy.

## Persistencia de las “tablas” A–D

| Qué | Dónde |
|---|---|
| Grilla cm (pie / rangos / seeds) | Generada en JS (`buildDimensionalMasterTables`); sobrevive al recargar porque vive en el código del admin |
| Identificadores persistentes | `profile_code` A–D + `fit_reusable_configs` (`fem-perfil-a`…`d`) |
| Asignación a producto | `product_fit_assignments` (sobrevive sesión) |
| Dependencia ML | **Ninguna** para clasificar/asignar FYL |
| `products.size_chart_id` | **No** lo toca `rpc_admin_assign_product_fit` |

Nombres canónicos UI: ver `PROFILE_META.table_name` y `docs/FYL_FIT_TABLAS_DIMENSIONALES_V2.2.md`.

## Producto `commercial_corrected` (diagnóstico, sin revertir)

Ver `79b-DIAGNOSTICO-BRIL2-…`. Perfil B, shift −1, labels vacíos, variantes 36–41, hay pedidos.

**¿Seguro pasar solo a `keep_original`?** Sí, vía `rpc_admin_assign_product_fit` con `allow_overwrite`, `profile_code=B`, `numbering_policy=keep_original` y motivo: no toca variantes, pedidos, SKU, QR ni `size_chart_id`; pone `suggested_shift=0`; escribe evento `reassigned`. **No ejecutado** hasta aprobación.

## Pendiente (fuera de esta entrega)

1. Publicar admin V2.2 tras revisión conjunta.
2. Decidir destino de BRIL2.
3. Migración ML de tablas pie A–D (cuando se autorice).
4. PDP / recomendaciones (fase posterior).
