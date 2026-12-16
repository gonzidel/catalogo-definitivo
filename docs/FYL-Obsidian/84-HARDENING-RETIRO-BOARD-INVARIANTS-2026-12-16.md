# 84 — Hardening invariantes tablero Retiro

**Fecha:** 2026-12-16  
**Clasificación:** TÉCNICA VERIFICADA  
**Rama:** `chore/retiro-board-invariants`  
**Tras:** incidente A60172 / nota 83

## Qué se agregó

1. **Canónica** en `docs/08_RETIRO_LOCAL.md` + punteros en `00_INDEX` y `AGENTS.md`.
2. **Tests** de invariante en `board-scope.test.ts` (SEDE/MyM/sin transporte/perfil Retira local + waiting VP ∉ Retiro; espejo Retiro→Pedidos OK).
3. **`npm run check:retiro-board`**: falla si el código de membresía vuelve a importar el espejo Pedidos→Retiro; lista en prod los Pedidos con waiting VP (solo lectura).
4. **Regla Cursor** `FYL-Retiro-Board-Invariants.mdc` (alwaysApply).

## Cómo usarlo

```bash
cd nj && npx tsx --test lib/orders/board-scope.test.ts
npm run check:retiro-board
# solo estático (sin red):
FYL_RETIRO_BOARD_SKIP_PROD=1 npm run check:retiro-board
```

## Por qué

El bug no fue un transporte mal cargado: fue una excepción de espejo. Sin test + chequeo estático, un agente puede “volver a ayudar” al local y reabrir el agujero.
