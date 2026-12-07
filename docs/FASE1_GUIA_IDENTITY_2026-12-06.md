# Fase 1 — Identidad de guías ML (código local)

Estado: **riesgos funcionales cerrados** en `feat/meli-integrada`. SQL **no aplicado**. Edge **no redesplegadas**.

Revisión final: [`FASE1_REVISION_FINAL_2026-12-06.md`](./FASE1_REVISION_FINAL_2026-12-06.md).

## Qué incluye

1. Motor canónico + hashes / `ml_revision` (migración 420 + rollback con archivo).
2. Gate conservador (`_shared/guide-guard.ts`): no recrea guías históricas `pending_verify`; bloquea altas nuevas; stock intacto.
3. Triggers auto-refresh ante `foot_size_standard` y holgura global.
4. Soft-link listings por `SIZE_GRID_ID`; pausa `pause_guide_and_publish` (420 la deja en true).
5. Admin `p_allowance` compatible con admin viejo tras SQL.

## No hacer aún

- Aplicar 420 / deploy / Fase 2 sin autorización
