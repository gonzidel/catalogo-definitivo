-- 423_sent_orders_notes_extras_and_promo_total_tests.sql
-- Smoke de contrato (sin datos). Correr en staging o local tras aplicar 423.

DO $$
BEGIN
  IF to_regprocedure('public.rpc_admin_add_order_items_atomic(uuid, jsonb, uuid)') IS NULL THEN
    RAISE EXCEPTION '423 FAIL: falta rpc_admin_add_order_items_atomic';
  END IF;

  IF to_regprocedure('public.fn_order_canonical_total(uuid, text)') IS NULL THEN
    RAISE EXCEPTION '423 FAIL: falta fn_order_canonical_total';
  END IF;

  IF position('sent' in pg_get_functiondef('public.trg_orders_total_exclude_missing()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '423 FAIL: trigger canónico no incluye status sent';
  END IF;

  IF position('notes_extras' in pg_get_functiondef('public.rpc_admin_add_order_items_atomic(uuid, jsonb, uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '423 FAIL: RPC no menciona notes_extras en el guard vacío';
  END IF;

  IF position('fn_order_canonical_total' in pg_get_functiondef('public.rpc_admin_add_order_items_atomic(uuid, jsonb, uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '423 FAIL: RPC no usa fn_order_canonical_total';
  END IF;

  RAISE NOTICE '423 OK: contratos sent-orders extras + promo total';
END $$;
