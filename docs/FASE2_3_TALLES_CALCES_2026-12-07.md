# Fases 2 y 3 — Módulo Talles y calces FYL (local)

**Fecha:** 2026-12-07  
**Rama:** `feat/talles-fases-2-3` (worktree `E:\PROYECTOS\fyl-talles-fases-2-3`)  
**Base:** `origin/nj-main` @ `2646f4d` (incluye Fase 1 / PR #8)  
**Estado:** aplicado en producción 2026-12-07 (SQL `421` + Firebase admin). **No** Fase 4.

Clasificación: **TÉCNICA VERIFICADA** (tests locales + smoke prod). Semillas/bandas: **EN EVALUACIÓN** (provisionales).

---

## 1. Funcionalidades implementadas

### Fase 2 — datos
- Familias: femenino, masculino, infantil, bebé (+ apparel fuera del analizador).
- Métodos de medición con instrucciones.
- Referencias versionadas `shoe` / `foot` (separadas de `foot_size_standard` ML).
- Reglas/perfiles A–D versionados (bandas en cm + shift sugerido).
- Análisis, mediciones y eventos de historial.
- RPC admin: catálogo, guardar, listar, detalle.
- Semilla experimental femenina 33–43 (37 medido 24,0 cm; resto +0,7 extrapolado).
- Rollback `421_ROLLBACK_…`.

### Fase 3 — admin
- `admin/size-charts.html` con pestañas: Analizador / Tablas maestras / Historial / Tablas ML.
- Analizador de una sola pantalla + opciones avanzadas plegadas.
- Resultado inmediato, confirmación/manual, preview de equivalencias (sin aplicar).
- Tablas ML: UI previa intacta (`initMlChartsPanel`).
- Fallback local si 421 no está aplicada (catálogo semilla + historial `localStorage`).

### Fuera de alcance (respetado)
- Sin asignación a productos / `products.size_chart_id`.
- Sin guías públicas ni guías ML nuevas.
- Sin cambios a `mapFootToSizes`, stock, SKU, QR, carritos, pedidos.
- Cutover 2026-12-07: SQL 421 + Firebase admin aplicados; sin cambios a productos/stock/ML listings.

---

## 2. Archivos creados / modificados

**Nuevos**
- `supabase/canonical/421_fit_module_talles_calces.sql`
- `supabase/canonical/421_ROLLBACK_fit_module_talles_calces.sql`
- `admin/fit-analyzer-engine.js`
- `admin/fit-module-api.js`
- `admin/fit-analyzer-ui.js`
- `admin/fit-masters-ui.js`
- `admin/fit-history-ui.js`
- `admin/size-charts-app.js`
- `test/size-fit-analyzer-engine.test.mjs`
- `scripts/fit-module-snapshots.mjs`
- `docs/assets/fit-module-fases-2-3/*`
- `docs/FASE2_3_TALLES_CALCES_2026-12-07.md`

**Modificados**
- `admin/size-charts.html` (carcasa con pestañas)
- `admin/size-charts.js` (export `initMlChartsPanel`)

---

## 3. Modelo de datos (Fases 2–3)

```
size_families
size_measurement_methods
size_reference_sets (kind: shoe|foot) ── size_reference_rows (origin: medido|extrapolado)
fit_rule_sets ── fit_rule_profiles (A–D, bandas cm, suggested_shift)
size_analyses ── size_analysis_measurements
              └─ size_analysis_events
```

No se crearon `product_fit_assignments` / `fit_guides` / `product_size_labels` (Fase 4+).

---

## 4. Migraciones y rollback

| Archivo | Uso |
|---------|-----|
| `421_fit_module_talles_calces.sql` | Aplicar en ensayo/prod **solo con autorización** |
| `421_ROLLBACK_fit_module_talles_calces.sql` | Drop RPCs + tablas del módulo |

Riesgo: bajo (aditivo, RLS cerrada, sin tocar operativos).  
Post-apply: `SELECT` a `size_families` (5 filas), `rpc_admin_fit_catalog()` con sesión products.

---

## 5. Capturas

- Escritorio analizador: `docs/assets/fit-module-fases-2-3/analizador-desktop.png`
- Celular analizador: `docs/assets/fit-module-fases-2-3/analizador-mobile.png`
- Escritorio maestras: `docs/assets/fit-module-fases-2-3/maestras-desktop.png`
- Celular maestras: `docs/assets/fit-module-fases-2-3/maestras-mobile.png`
- HTML estáticos equivalentes en el mismo directorio.

---

## 6. Pruebas automatizadas

```
npm run test:sizes
```

Resultado 2026-12-07: **48/48 OK** (incluye motor ML Fase 1 + motor fit Fases 2–3 + casos de negocio).

---

## 7. Casos de negocio

| Caso | Medida | Resultado motor |
|------|-------|-----------------|
| 36 / 22,0 | individual | B (−1,3 cm), ref extrapolada |
| 39 / 24,0 | individual | B (−1,4 cm), ref extrapolada |
| 41 / 24,5 | individual | A (−2,3 cm), provisional + revisión |
| 37 / 24,0 | individual | C (0 cm), ok |
| 36 / 24,7 | compartida | sin auto; clasificación manual |

Corrección de numeración: solo preview; `apply_correction=false`.

---

## 8. Pendiente de calibración

1. Método exacto de la medición experimental del 37.
2. Bandas A–D definitivas.
3. Referencias masculino / infantil / bebé.
4. Diferencias reales abierto vs cerrado (hoy copia provisional).
5. Referencias foot públicas (hoy shoe−1,0 extrapolado; no publicar).
6. Regla fina de talles dobles (punto medio vs medir cada uno).
7. Criterio de excepción en bases compartidas.

---

## 9. Procedimiento de apply (requiere autorización)

1. Backup / ensayo preferible.
2. SQL Editor: `421_fit_module_talles_calces.sql`.
3. Verificar: `select code from size_families order by sort_order;` → 5 filas.
4. Deploy admin Firebase **desde este worktree limpio** (contiene `nj-main`+F1+F2/3), solo tras OK:
   - `npm run deploy:firebase` (hosting), con system CA si aplica.
5. Smoke: pestañas Analizador/Maestras/Historial/Tablas ML; un análisis guardado vía RPC.
6. No promover cambios ML ni tocar pause de publicación ML.
7. Rollback: `421_ROLLBACK_…` + redeploy admin del commit previo.

---

## 10. Veredicto preparación producción

**APTO PARA ENSAYO / APPLY CONTROLADO** del SQL 421 + admin, **previa autorización explícita**.

No APTO automático a producción sin:
- autorización de SQL + Firebase,
- smoke post-apply,
- confirmación de que Tablas ML siguen operativas.

Fase 4 **no iniciada**.

---

## 11. Ajustes funcionales 2026-12-07 (post-entrega)

### Bandas provisionales actualizadas
| Perfil | Banda (cm) | Shift sugerido |
|--------|------------|----------------|
| A | ≤ −1,05 | −2 |
| B | (−1,05 … −0,35] | −1 |
| C | (−0,35 … +0,35) | 0 |
| D | ≥ +0,35 | 0 |

Desvíos ≤ −1,75 cm → revisión adicional (`desvio_extremo`). Sin auto-corrección. Métodos incompatibles no se comparan.

### Persistencia
- Eliminado guardado operativo en `localStorage`.
- Cálculo permitido con semilla local si hay refs compatibles.
- Guardado/historial solo vía RPC Supabase; si 421 no está, botón deshabilitado + banner explícito.

### Casos de negocio (refs experimentales)
| Caso | Resultado UI/tests |
|------|--------------------|
| 36 / 22,0 | A (−1,3), preview 36→34 |
| 39 / 24,0 | A (−1,4) |
| 41 / 24,5 | A (−2,3) + revisión extrema |
| 37 / 24,0 | C (0) |
| 36 / 24,7 compartida | manual, `skipped_shared` |

### Cutover producción 2026-12-07
- SQL `421_fit_module_talles_calces.sql` aplicada en fyl-core (`dtfznewwvsadkorxwzft`).
- Admin Firebase `catalogo-fyl-test` → `app.fylmoda.com.ar` con módulos F2/3.
- `admin/fit-module-qa.html`: ignore de hosting + redirect 302 a `size-charts.html` (no operativa).
- Smoke RPC: catálogo, save 1/N, auto/manual, familia sin refs, base compartida, historial cross-sesión, deny sin `products`, ML overview intacto.
- Filas `TEST-FASE23-PROD` / `TEST-SMOKE-2026-12-07` creadas y retiradas (0 residuales).
- Refs/bandas siguen `provisional` / **EN EVALUACIÓN**.

### Tests
Engine unit: **10/10 OK**. Suite sizes previa: **49/49 OK**.

### Capturas reales (UI funcional, no snapshots estáticos)
- `docs/assets/fit-module-fases-2-3/qa-analizador-desktop-caso36.png`
- `docs/assets/fit-module-fases-2-3/qa-analizador-desktop-caso41-extremo.png`
- `docs/assets/fit-module-fases-2-3/qa-analizador-mobile-compartida.png`
- `docs/assets/fit-module-fases-2-3/qa-maestras-desktop.png`
- Harness local: `admin/fit-module-qa.html` (no operativa en prod).

### Veredicto cutover
**APTO** Fases 2–3 en producción (provisional). Fase 4 **no iniciada**.
