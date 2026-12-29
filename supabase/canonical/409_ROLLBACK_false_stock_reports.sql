-- 409_ROLLBACK_false_stock_reports.sql
-- Revierte el aviso de falso stock.
-- Las sumas "hay más" ya aplicadas quedan en variant_size_warehouse_stock
-- y en stock_history (change_type adjustment). Este rollback no las deshace.

BEGIN;

DROP FUNCTION IF EXISTS public.rpc_false_stock_resolve_alert(uuid);
DROP FUNCTION IF EXISTS public.rpc_false_stock_list_alerts(text);
DROP FUNCTION IF EXISTS public.rpc_false_stock_answer(uuid, text, text, integer, text, text, text);
DROP FUNCTION IF EXISTS public.rpc_false_stock_check(jsonb);
DROP FUNCTION IF EXISTS public.fn_false_stock_should_ask(uuid, text);
DROP TABLE IF EXISTS public.stock_false_stock_reports;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
