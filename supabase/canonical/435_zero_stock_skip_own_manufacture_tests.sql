-- 435_zero_stock_skip_own_manufacture_tests.sql
-- Lectura: se puede correr en producción (no muta).
SELECT
  prosrc LIKE '%own_manufacture%' AS ok_saltea_fyl,
  prosecdef AS ok_security_definer,
  has_function_privilege('authenticated', oid, 'EXECUTE') AS ok_authenticated,
  NOT has_function_privilege('anon', oid, 'EXECUTE') AS ok_anon_no,
  (SELECT count(*) FROM public.suppliers WHERE code = 'FYL') = 1 AS ok_un_solo_fyl
FROM pg_proc
WHERE oid = 'public.rpc_admin_zero_variant_size_stock(uuid,text,uuid)'::regprocedure;
