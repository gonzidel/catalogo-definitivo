# Fase 0 — Integración local talles / Mercado Libre (2026-12-06)

Estado: **cerrada**. Commit local + push de respaldo de la rama. No hay PR, merge a `nj-main`, migrate, deploy a producción ni cambio en Mercado Libre.

## 1. Estado de la integración local

| Ítem | Valor |
|------|--------|
| Worktree | `E:\PROYECTOS\fyl-meli-integrada` |
| Rama | `feat/meli-integrada` |
| Base | `origin/nj-main` @ `e065a43` |
| Merge | `feat/meli-integration` @ `5b9cbb5` (`--no-ff`) |
| Tip Fase 0 (docs/tests) | `f89f8cd` |
| Merge ML previo | `270c2c8` |
| Remoto | `origin/feat/meli-integrada` (tracking; push de respaldo OK) |
| Ahead de `origin/nj-main` | 17 commits (15 ML + 1 merge + 1 cierre F0) |
| Archivos del merge ML | 33 agregados, +3718 líneas, 0 borrados |
| Intersección con cambios de `nj-main` desde merge-base | **0 archivos** (merge textualmente limpio) |
| Incluye `3f5d41a` | No |
| PR / merge a `nj-main` | **No realizados** |
| `docs/15_PRODUCCION_NJ_ACTUAL.md` | **No modificado** (no se registró como producción) |

Carpeta principal (`CATALOGO DEFINITIVO` en `fix/disk-io-purga-cron-y-admin-customers`) quedó intacta y sucia como estaba; no se usó para el merge.

## 2. Archivos creados y modificados (post-merge, Fase 0)

Creados en el worktree:

- `supabase/canonical/verify_talles_meli_readonly.sql` — SELECTs de verificación (no ejecutados)
- `test/size-engine.characterization.test.mjs`
- `test/fixtures/size-engine-vectors.json`
- `docs/FASE0_INTEGRACION_TALLES_MELI_2026-12-06.md` (este archivo)

Modificados:

- `package.json` — script `test:sizes`
- `test/size-charts-admin-integration.test.mjs` — acepta RPC de 378+402 (el admin ya llama 7 RPC tras integrar ML; el test viejo esperaba solo 5 de la 378)

Fuera del repo (respaldo solo lectura):

- `E:\PROYECTOS\_fyl-backups\edge-functions-fase0-2026-12-06\`
  - `deployed-from-supabase/` — snapshot descargado de las 10 `meli-*`
  - `repo-at-HEAD/` — copia limpia del tip para comparar
  - `unversioned/` — `meli-agent-read`, `dynamic-endpoint`, `fyl-agent-video`, `crm-events-dispatch`
  - `compare-report.json`, `README.txt`

**No se modificó** el algoritmo en `meli-publish/copy.ts`.

## 3. Resultado de las pruebas

### Auditoría previa

Los `test/*.test.mjs` de unidad son locales (importan módulos / leen archivos). No escriben en Supabase ni invocan Edge Functions.  
`test/smoke-prod-nj-markers.mjs` hace `fetch` GET a URLs públicas: **no se ejecutó** en esta fase.

### Ejecutados

```text
npm run test:sizes          → 25/25 pass
node --test test/orders-domain-open-order.test.mjs → 4/4 pass
```

Caracterización del motor (`mapFootToSizes` / `footLengthCm`):

- Caso de negocio 36/24 cm plantilla / holgura 1.0 → ML 35
- Corrimiento solo hacia abajo (calza grande conserva números)
- Holgura por tabla vs 1.5 general
- `largo_pie` ignora allowance
- Errores: `talle_no_numerico`, `pie_fuera_de_referencia`, `tabla_vacia`, `talles_repetidos`
- Nota: comparación exacta `diff === 0.4` puede fallar por float (`0.4000… > 0.4`); el umbral efectivo es `diff > 0.4`

## 4. Diferencias código desplegado vs repositorio

Proyecto: `dtfznewwvsadkorxwzft`. Descarga: `supabase functions download … --use-api` (solo lectura).

| Función / archivo | ¿Idéntico (normalizado)? | Nota |
|-------------------|--------------------------|------|
| `meli-publish/*` | Sí | Incluye `copy.ts` (motor) |
| `meli-validate/index.ts` | Sí | |
| `meli-onboard/index.ts` | Sí | |
| `meli-onboard/price.ts` | Solo CRLF | |
| `meli-detail-image`, `meli-probe`, `meli-token-refresh` | Solo CRLF | |
| `meli-sync/index.ts` | Lógica igual | Deploy sin bloque de comentarios de cabecera |
| `meli-notifications/index.ts` | Lógica igual (diff cosmético) | Idem comentarios |
| `meli-oauth-callback/index.ts` | Lógica igual | Acentos quitados en comentarios en deploy |
| `meli-chart/index.ts` | Lógica igual | Deploy importa `./copy.ts` (copia embebida); repo importa `../meli-publish/copy.ts` |
| `meli-chart/copy.ts` | Solo en deploy | `mapFootToSizes` **idéntico** al del repo |

Conclusión: el motor de talles publicado coincide con el del repo. Las diferencias relevantes son empaquetado/comentarios, no reglas de negocio.

### Funciones sin fuente en git (respaldadas, no versionadas aquí)

| Slug | Archivos respaldados |
|------|----------------------|
| `meli-agent-read` | `index.ts`, `core.ts` |
| `dynamic-endpoint` | `meta-feed.ts` |
| `fyl-agent-video` | `index.ts`, `core.ts` |
| `crm-events-dispatch` | `index.ts` |

Pendiente de decisión (no en Fase 0): versionarlas en el repo o declararlas fuera de alcance.

## 5. Estado de migraciones

**No verificado en vivo** (sin credencial privilegiada desde el agente). Inferencia previa: 378–402 probablemente aplicadas porque `meli-chart` desplegado usa `foot_allowance_cm`.

Para confirmar: ejecutar a mano  
`supabase/canonical/verify_talles_meli_readonly.sql`  
en el SQL Editor de fyl-core (solo SELECT).

## 6. Riesgos y bloqueantes pendientes

1. **Backend ML sigue solo en disco / rama local** hasta push+PR+merge autorizados. Otro agente que parta de `nj-main` no lo ve.
2. **F-2 vigente en producción**: cada save sube `version` y forma parte de la clave de guía ML.
3. **F-4 vigente**: `previewMlSizes` (admin) duplica `mapFootToSizes`; `meli-validate` puede divergir en otros puntos (fuera del motor puro caracterizado).
4. **Numeración de migraciones**: colisiones 379/384 y archivos 403–418 en otras ramas; reservar número **después** del SQL de verificación.
5. **4 funciones sin fuente**: respaldadas; riesgo de pérdida si se redeploya sin copia.
6. **Descarga CLI**: `functions download` escribe por defecto en el workdir del proyecto; en esta fase se restauró el worktree con `git checkout` tras copiar al backup. Usar directorio temporal dedicado en el futuro.
7. **Guarda de coherencia / `content_hash`**: aún no implementadas (Fase 1).
8. **Test admin**: quedó alineado a 378+402 en esta rama; en `nj-main` sin ML el archivo 402 no existe (el test de esta rama no aplica allí hasta merge).

## 7. Consultas SQL para ejecutar manualmente

Archivo: [`supabase/canonical/verify_talles_meli_readonly.sql`](../supabase/canonical/verify_talles_meli_readonly.sql)

Bloques: columnas `size_charts` / `meli_size_charts` / `meli_listings` / `products`; RPC; triggers; grants; crons `meli-*`; `meli_settings`; conteos; `foot_size_standard`; guías vs `version` actual; distribución de `ml_chart_id`.

Pegar y correr en SQL Editor. Devolver resultados (o capturas) antes de autorizar Fase 1.

## 8. Propuesta de ejecución de Fase 1 (requiere nueva autorización)

Alcance propuesto (sin empezar):

1. Migración aditiva: `size_charts.content_hash`, `size_charts.ml_revision` (backfill), `meli_listings.meli_size_chart_id`; RPC save atómico con `p_allowance`; impacto admin; reutilización de guía por **hash** al restaurar contenido.
2. Guarda `guia_de_talles_dispar` y coherencia **antes** de `meli_enabled` en numeración corregida.
3. Motor compartido `_shared/size-engine.js` + copia generada admin + alinear `meli-validate` (sin cambiar reglas de `mapFootToSizes`).
4. Pruebas: restauración A→B→A, concurrencia, guías preexistentes, vectores dorados sin regresión.
5. Orden: SQL en ensayo → verificar → SQL prod con OK explícito → deploy Edge escalonado → admin.

**No incluido en Fase 1:** push/PR (puede pedirse aparte como cierre de F0), módulo de analizador, cambios de publicaciones ML, 73 ítems manuales.

---

Fin de Fase 0. Esperar autorización explícita para push/PR y/o Fase 1.
