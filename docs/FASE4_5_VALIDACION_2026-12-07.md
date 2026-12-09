# Validación final Fases 4–5 — 2026-12-07

**Rama:** `feat/talles-fases-4-5`  
**Worktree:** `E:\PROYECTOS\fyl-talles-fases-4-5`  
**Alcance:** verificación + refuerzo atómico. Sin Firebase deploy, sin 422 en fyl-core, sin publicaciones ML, sin Fase 6.

## 0. Respaldo remoto

- Push autorizado a `origin/feat/talles-fases-4-5`.
- Riesgo auto-deploy: **ninguno a producción NJ**. El proyecto Vercel `nj` no está conectado a GitHub. Push a rama ≠ `main` solo Preview de `catalogo-definitivo`.

## 1. Guardado atómico — evidencia

### Hallazgo previo
El flujo original hacía: variantes comerciales → `saveProductSizeLabels` → `assignProductFit` en llamadas separadas. Un fallo en labels dejaba talles comerciales sin equivalencias.

### Resolución (antes de habilitar corrección comercial operativa)
1. RPC `rpc_admin_save_product_fit_bundle` (en migración 422 local): labels + assignment + validación de cobertura en **una sola transacción PL/pgSQL**. Si faltan equivalencias para algún `variant_sizes.size`, hace `RAISE` y revierte el bundle.
2. Cliente `finalizeFitBundleOrDemote` (`admin/fit-save-atomic.js`):
   - `commercial_corrected` sin labels → demota a `draft` sin llamar bundle.
   - Fallo del bundle → demota a `draft` y marca no operativo.
   - `keep_original` no demota ante fallo blando.
3. `products.js` usa solo el bundle para persistir calce/equivalencias.

### Pruebas automatizadas (simulación de fallo)
`test/size-fit-save-atomic.test.mjs`:
- sin labels → demote draft, bundle no llamado
- error simulado del bundle → demote draft
- keep_original con error → no demote
- éxito commercial_corrected → ok sin demote

`npm run test:sizes` → **58/58 OK**.

## 2. Ciclo de vida (lógica + interfaces)

Caso canónico fábrica `36–41` → comercial `34–39` (perfil A, −2, confirmado):

| Paso | Estado |
|------|--------|
| Curva + confirmación en ficha producto | Implementado (`product-fit-control` + motor) |
| Persistencia comercial en `variant_sizes` | Via RPC stock existente |
| Equivalencias atómicas | Bundle 422 + demote |
| Nuevos colores/variantes | Reutilizan `variant_sizes.size` comercial; no re-corren shift |
| Reposición (Stock) | Muestra `FYL x · fábrica y` cuando hay labels |
| Edición / duplicación | Clone hace `resetForNew` del calce; no segunda corrección automática |
| Etiquetas | Pantalla con ambas; ZPL comercial |
| PAU / preparación | `attachFactorySizesToOrder` + formato compartido |
| Recepción compras | Hint “(comercial FYL)” en líneas; sin sistema nuevo |

Prueba E2E autenticada contra DB 422: **pendiente** (422 no aplicada).

## 3. Equivalencias y seguridad operativa

| Regla | Mecanismo |
|-------|-----------|
| Sin equivalencias contradictorias mismo comercial | `UNIQUE (product_id, commercial_size)` |
| Reposición no crea talles fábrica como comerciales | Stock opera sobre `variant_sizes.size` comercial; fábrica solo informativa |
| Cambiar perfil no renombra talles existentes | Asignación no escribe `variant_sizes` |
| Quitar asignación conserva labels | `rpc_admin_clear_product_fit` + UI “Quitar asignación” |
| Duplicar no re-corrige | `productFitControl.resetForNew()` en clone |
| Pedidos históricos intactos | No se muta `order_items.size` |

## 4. Mercado Libre

- Asignar FYL **no** toca `products.size_chart_id`.
- Preflight: blockers si `commercial_corrected` con labels incompletos o tabla ML con etiquetas ≠ comerciales; `sin_referencia` bloquea preparar ML.
- UI: al marcar “Habilitar ML”, consulta preflight y desmarca si hay blockers.
- No se hicieron publicaciones reales.

## 5. Asignaciones (UI)

Cubiertas en módulos: asignación directa, desde analizador, historial, masiva, reasignación con motivo, quitar asignación, bloqueo corrección sin referencias. Smoke autenticado con 422 pendiente.

## 6. Ensayo de migración (solo lectura)

**fyl-core (`dtfznewwvsadkorxwzft`)** — SELECT:
- 421 presente (`size_families`, `size_analyses`, `rpc_admin_fit_catalog`)
- 422 **ausente** (`product_fit_assignments`, `product_size_labels`, `rpc_admin_save_product_fit_bundle` = false)
- Numeración 422 libre/disponible en repo canónico

**Staging aislado:** proyectos `fyl-catalogo`, otros INACTIVE. No se aplicó 422 en ninguno (sin autorización de ensayo SQL y sin fixture confirmado equivalente a fyl-core). **No se usó producción como ensayo.**

## 7. Capturas

- `docs/assets/fit-module-fases-4-5/fases-4-5-overview.png`
- `docs/assets/fit-module-fases-4-5/preview-static.html`

## 8. Git

- Rama remota actualizada tras push de respaldo.
- Commits posteriores de validación/atómico: ver `git log origin/nj-main..HEAD`.

## 9. Bloqueantes reales para producción

1. Migración 422 **no aplicada** (ni staging ni prod).
2. Falta smoke autenticado end-to-end con 422 en entorno aislado.
3. Falta prueba física Zebra con equivalencias.
4. Referencias/bandas siguen provisionales.

## 10. Veredicto

- Ensayo aislado Docker (`fyl-fit-essay-422`) completado el mismo día: ver `docs/FASE4_5_ENSAYO_FINAL_2026-12-07.md`.
- **APTO** para cutover controlado / apply 422 con autorización explícita.
- **NO APTO para producción** hasta apply en fyl-core + smoke autenticado + autorización explícita de SQL/Firebase.
