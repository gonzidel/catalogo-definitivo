-- 427_ROLLBACK_cod_manual_settlements.sql
-- Vuelve a mostrar en pendientes los pedidos marcados como rendidos a mano.
-- No toca orders ni stock.

drop function if exists public.rpc_cod_mark_order_rendido(uuid, uuid, jsonb);
drop table if exists public.cod_manual_settlements;

select pg_notify('pgrst', 'reload schema');
