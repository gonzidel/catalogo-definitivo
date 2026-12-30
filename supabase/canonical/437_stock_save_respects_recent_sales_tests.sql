-- 437_stock_save_respects_recent_sales_tests.sql
-- Lectura: se puede correr en producción (no muta).
SELECT proname,
  prosrc LIKE '%stock_changed%' AS ok_avisa,
  prosecdef AS ok_security_definer,
  has_function_privilege('authenticated', oid, 'EXECUTE') AS ok_authenticated,
  NOT has_function_privilege('anon', oid, 'EXECUTE') AS ok_anon_no
FROM pg_proc
WHERE oid IN (
  'public.rpc_save_product_variant_initial_stock(uuid,jsonb)'::regprocedure,
  'public.rpc_set_variant_size_stock_batch(jsonb,text)'::regprocedure);
