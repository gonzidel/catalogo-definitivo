# Fase 1 — Identidad de guías ML (en curso, código local)

Estado: **implementado en rama `feat/meli-integrada`**. SQL **no aplicado** en producción. Edge **no redesplegadas**.

## Qué incluye

1. Motor canónico `supabase/functions/_shared/size-engine.js` (`mapFootToSizes@v1`); `copy.ts` re-exporta; `admin/size-engine.js` generado; `npm run sync:size-engine` enganchado a `build`.
2. Migración [`420_size_charts_guide_identity.sql`](../supabase/canonical/420_size_charts_guide_identity.sql) + rollback.
3. Admin: guardado atómico con `p_allowance`.
4. Edge: lookup por `guide_content_hash` con fallback a `version`; `guia_de_talles_dispar`; `meli-validate` usa `size_map` para SIZE; chart/onboard guardan hashes.

## Aplicar en producción (requiere autorización explícita)

1. Correr antes [`verify_talles_meli_readonly.sql`](../supabase/canonical/verify_talles_meli_readonly.sql) y revisar resultados.
2. Aplicar `420_size_charts_guide_identity.sql` en SQL Editor (mostrar riesgo/rollback).
3. Verificar columnas/hashes/RPC.
4. Recién entonces `supabase functions deploy` de meli-chart, meli-onboard, meli-publish, meli-validate (orden: SQL primero).
5. Publicar admin (Firebase) solo con worktree limpio que contenga estos cambios.

## Riesgo

- Medio en SQL (aditivo; cambia firma de `rpc_admin_save_size_chart` → hace falta redeploy/reload PostgREST y admin).
- Edge vieja sigue funcionando con `version` hasta el deploy.
- Backfill marca guías históricas; no migra publicaciones ni inventa hashes en `unreconstructable`/`incompatible`.
