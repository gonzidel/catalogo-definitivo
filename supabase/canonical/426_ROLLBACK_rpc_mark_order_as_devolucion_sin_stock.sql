-- 426_ROLLBACK_rpc_mark_order_as_devolucion_sin_stock.sql
-- Quita solo la firma sin stock. No toca rpc_mark_order_as_devolucion.

drop function if exists public.rpc_mark_order_as_devolucion_sin_stock(uuid, uuid, jsonb);

select pg_notify('pgrst', 'reload schema');
