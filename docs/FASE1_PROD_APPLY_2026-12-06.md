# Fase 1 — Aplicación producción 2026-12-06

Commit: `e33c7f1` · Rama: `feat/meli-integrada` (pusheada a origin).

## Hecho

| Paso | Estado |
|------|--------|
| A Pre-verify + backup + push | OK |
| B Migración 420 | OK (Management API 201) |
| C Post-SQL (pausa, UNIQUE, inflight) | OK |
| D Edge meli-chart/onboard/publish/validate | OK |
| E Admin Firebase | **BLOQUEADO** — `firebase login --reauth` requerido |
| F Smoke pausa Edge | OK (onboard/publish/chart → `paused:true`) |
| G Reactivación | **NO hecha** (pendiente E) |
| H Cierre | Parcial — pausa sigue activa |

## Backup

`agent-tools/fase1-prod-backup-2026-12-06/` — pre-state JSON, 420/rollback, edge-pre (funciones descargadas antes del deploy).

## Para completar

1. `firebase login --reauth`
2. Desde worktree limpio en `e33c7f1` / `feat/meli-integrada` (contiene `origin/nj-main`):  
   `firebase deploy --only hosting --project catalogo-fyl-test`
3. Smoke admin (save tabla / holgura).
4. `update meli_settings set pause_guide_and_publish = false where id;`
5. Verificar published=243, guides_created sin salto masivo, sync activo.

## Git

No mergear a `nj-main` todavía sin autorización. El trabajo vive en `origin/feat/meli-integrada@e33c7f1` para no perderse ante deploys desde otras bases.
