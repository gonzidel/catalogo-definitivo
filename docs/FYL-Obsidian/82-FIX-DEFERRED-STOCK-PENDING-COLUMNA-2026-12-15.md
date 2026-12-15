# 82 — Fix: falta `order_items.deferred_stock_pending` (espera /orders)

**Fecha:** 2026-12-15  
**Clasificación:** TÉCNICA VERIFICADA  
**Rama:** `fix/deferred-stock-pending-column`  
**Síntoma:** En `/orders`, al enviar una pregunta de producto en espera al local → toast `record "v_row" has no field "deferred_stock_pending"`.

## Causa

`rpc_mark_order_item_waiting_source` (cuerpo actual de la migración **423**) hace `SELECT oi.*, o.local_deferred_pickup INTO v_row` y luego lee `v_row.deferred_stock_pending`.

La columna se definió en **312** pero **no estaba en fyl-core** (verificado 2026-12-15: 0 columnas `*defer*`/`*pending*` en `order_items`). PL/pgSQL no valida el campo al `CREATE FUNCTION`; falla en runtime.

## Fix

Migración **425**: `ADD COLUMN deferred_stock_pending`, backfill de `awaiting_apartado` en pedidos `local_deferred_pickup`, trigger `fn_order_items_set_deferred_pending` (mismo criterio que 312). No reescribe RPCs.

## Aplicado en fyl-core

**2026-12-15** vía Management API (credencial Supabase CLI). Verificación:

- `order_items.deferred_stock_pending` presente (`col_ok=1`)
- trigger `trg_order_items_set_deferred_pending` presente (`trg_ok=1`)
- backfill: 25 filas con `deferred_stock_pending = true`

## Por qué pasó

1. La feature “espera diferida” se diseñó en la migración **312** (columna + RPCs).
2. En prod se fue publicando **código NJ/admin** y más tarde la **423** (plazo retiro) **reemplazó** `rpc_mark_order_item_waiting_source` asumiendo que la columna 312 ya existía.
3. La **312 nunca se aplicó** en fyl-core (o no quedó la columna). Postgres **no valida** nombres de campos de `record` al hacer `CREATE FUNCTION`; solo falla cuando alguien ejecuta la RPC (marcar espera / pregunta al local).
4. Resultado: la web llamaba una función “nueva” contra un esquema incompleto → `record "v_row" has no field "deferred_stock_pending"`.

## Verificación manual

Reintentar en `/orders` marcar espera / pregunta al local en un pedido Activos: no debe aparecer el toast de `v_row`.

## Prevención (para que no vuelva a pasar)

1. Contrato vivo: `supabase/schema-contract.json` + `npm run check:prod-schema`.
2. Regla de agentes: `.cursor/rules/FYL-Supabase-Production-Safety.mdc` (sección Schema contract).
3. Runbook: pre-deploy SQL exige el check si hay `CREATE OR REPLACE FUNCTION`.
4. Regla de migraciones: si una función nueva depende de una columna, el DDL de esa columna va en la **misma** migración (`ADD COLUMN IF NOT EXISTS`), no “confiar” en que la migración anterior ya se aplicó en prod.

## Rollback

`425_ROLLBACK_order_items_deferred_stock_pending.sql` (vuelve a romper la RPC 423 si se aplica).
