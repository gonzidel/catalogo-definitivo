-- 422_ROLLBACK_fn_effective_price_batch.sql
-- Revierte 422_fn_effective_price_batch.sql. La función es solo lectura y nada en la
-- base depende de ella; el frontend debe tolerar su ausencia (el carrito vuelve a
-- mostrar el snapshot, y el checkout sigue cobrando get_effective_price).

drop function if exists public.fn_effective_price_batch(uuid[]);

select pg_notify('pgrst', 'reload schema');
