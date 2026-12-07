# Cutover controlado Fases 4–5 — 2026-12-07

**Rama:** `feat/talles-fases-4-5`  
**Proyecto SQL:** fyl-core (`dtfznewwvsadkorxwzft`)  
**Admin:** Firebase `catalogo-fyl-test` → `app.fylmoda.com.ar`  
**Fase 6:** no iniciada · **ML pubs:** ninguna

## Estado

| Paso | Estado |
|------|--------|
| Git limpio + push origin | OK (`3efc948` + hotfix posterior) |
| Prerrequisitos 421 en fyl-core | OK |
| Backup pre-422 | `E:\PROYECTOS\_fyl-backups\fit-422-cutover-2026-12-07\` |
| Apply `422` | **APLICADA** |
| Hotfix `422b` (orden clear event) | **APLICADA** |
| Verify objetos/RPC/RLS/grants | OK |
| Integridad variant_sizes pre | fp `c9343b3d…` n=22809 |
| Integridad post (+3 talles TEST) | n=22812; activos 771 sin cambio |
| Smoke auth SQL keep_original | OK (assign → get → search → preflight → clear) |
| Firebase admin deploy | **OK** 2026-12-07 `firebase deploy --only hosting --project catalogo-fyl-test` desde `feat/talles-fases-4-5` @ `5aa7dce` |
| Smoke marcadores prod | **12/12 OK** (incl. `fit-save-atomic` + `fit-rollout-flags`) |
| Etiquetas Zebra | Sin cambios vs sistema actual (solo talle comercial en ZPL/UI etiquetas) |
| Merge `nj-main` | PR #11 |
| Corrección comercial empleados | **RESTRINGIDA** (`FIT_COMMERCIAL_CORRECTION_ENABLED=false`) |
| Asignación keep_original / perfiles | **HABILITADA** |

## Producto de prueba

- Handle `test-fase45-cutover-keep` · status **draft** · `meli_enabled=false`
- UUID `aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001`
- No publicar / no activar comercialmente

## Rollback

1. SQL: `supabase/canonical/422_ROLLBACK_fit_module_product_assignments.sql` (restaura ML 385).
2. Hotfix 422b queda absorbido por el rollback (drop clear + recreate 421 assert).
3. Admin: Firebase Hosting → historial (versión previa 2026-12-07 Fases 2–3).
4. Flag: mantener `FIT_COMMERCIAL_CORRECTION_ENABLED=false`.

## Zebra física

Plantillas ZPL y flujo de impresión **sin cambios** respecto del sistema actual: la etiqueta lleva solo el **talle comercial** (sin talle de fábrica). La equivalencia fábrica↔comercial se ve en productos/stock/recepción/reposición/PAU, no en la etiqueta.

1. Abrir `docs/assets/fit-module-fases-4-5/ensayo-etiqueta-36-41-a-34-39.zpl`
2. Enviar raw a Zebra GK420t (QZ Tray / herramienta ZPL).
3. Verificar talles comerciales `34` / `35` (sin texto de fábrica en la etiqueta).
4. Tras OK + smoke UI: poner `FIT_COMMERCIAL_CORRECTION_ENABLED=true` en `admin/fit-rollout-flags.js`, commit, redeploy admin.

## Veredicto parcial

**SQL 422 APTO en producción (con 422b).**  
**Admin NO desplegado aún** (reauth Firebase).  
**Corrección comercial NO habilitada** para empleados.  
**Asignaciones keep_original** listas tras deploy admin.
