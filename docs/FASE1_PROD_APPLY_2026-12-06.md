# Fase 1 — Aplicación producción 2026-12-06

Commit de código: `e33c7f1` · Informe/cierre: rama `feat/meli-integrada` (integrada a `nj-main`).

## Hecho

| Paso | Estado |
|------|--------|
| A Pre-verify + backup + push | OK |
| B Migración 420 | OK |
| C Post-SQL (pausa, UNIQUE, inflight) | OK |
| D Edge meli-chart/onboard/publish/validate | OK |
| E Admin Firebase `catalogo-fyl-test` | OK (2026-12-06, `NODE_OPTIONS=--use-system-ca`) |
| F Smoke | OK — marcadores NJ/admin 8/8; `p_allowance` en admin JS |
| G Reactivación | OK — `pause_guide_and_publish=false` (singleton `id=true`) |
| H Post-checks | OK — 243 published, 6 guías, 0 issues, sync reciente |

## Post-reactivación (evidencia)

- published: **243** (grids principales sin recreación masiva)
- guides_created: **6** (3 `pending_verify`, 3 `unreconstructable`)
- pending guides/listings: **0**
- issues abiertos guía: **0**
- meli-sync: active; `max(last_synced_at)` reciente
- onboard post-pause: `products:0` (sin cola; no recreó guías)

## Backup

`agent-tools/fase1-prod-backup-2026-12-06/`

## Git

- Código F1 en `feat/meli-integrada` → merge a `nj-main` (autorizado).
- Evita que un deploy futuro desde `nj-main` pelado pierda F1 admin/Edge contratos.

## Fases 2–3

No iniciadas.
