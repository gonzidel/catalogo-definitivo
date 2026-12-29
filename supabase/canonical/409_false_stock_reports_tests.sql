-- 409_false_stock_reports_tests.sql
-- Lectura: se puede correr en producción (no muta).
-- Comportamiento: solo en una transacción con ROLLBACK, nunca suelto.

-- 1) Objetos y permisos (lectura)
SELECT
  to_regclass('public.stock_false_stock_reports') IS NOT NULL AS ok_table,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.stock_false_stock_reports'::regclass) AS ok_rls,
  NOT has_table_privilege('anon', 'public.stock_false_stock_reports', 'SELECT') AS ok_anon_no_select,
  NOT has_table_privilege('authenticated', 'public.stock_false_stock_reports', 'SELECT') AS ok_auth_no_select,
  NOT has_table_privilege('authenticated', 'public.stock_false_stock_reports', 'INSERT') AS ok_auth_no_insert,
  has_table_privilege('service_role', 'public.stock_false_stock_reports', 'SELECT') AS ok_service_select,
  has_function_privilege('authenticated', 'public.rpc_false_stock_check(jsonb)', 'EXECUTE') AS ok_auth_check,
  NOT has_function_privilege('anon', 'public.rpc_false_stock_check(jsonb)', 'EXECUTE') AS ok_anon_no_check,
  NOT has_function_privilege('authenticated', 'public.fn_false_stock_should_ask(uuid, text)', 'EXECUTE') AS ok_auth_no_helper,
  (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'stock_false_stock_reports') = 0 AS ok_no_policies;
