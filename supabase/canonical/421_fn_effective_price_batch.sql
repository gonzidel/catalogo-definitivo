-- 421_fn_effective_price_batch.sql
-- Precio vigente por variante, en batch, para que el carrito NJ detecte precios
-- que cambiaron desde que la clienta agregó el producto (oferta que terminó o
-- empezó, cambio de lista) y se lo avise antes de "Hacer pedido".
--
-- Autoridad de precio: public.get_effective_price(variant_id). Es la MISMA función
-- que usa rpc_checkout_cart desde la migración 335 para cobrar. Esta función es solo
-- un envoltorio batch: no duplica la lógica de ofertas, así el precio avisado y el
-- cobrado no pueden diverger.
--
-- Solo lectura. No toca stock, carritos, pedidos ni RLS.
-- security invoker (igual que fn_sellable_stock_batch): respeta RLS.
--   * product_variants: auth_select_variants (active is true). Una variante inactiva
--     no devuelve fila → el cliente la deja como está (el chequeo de stock la marca).
--   * color_price_offers: authenticated_select_active_offers (migración 152).
-- Máx 500 variant_ids por llamada (mismo tope que fn_sellable_stock_batch).
--
-- Grants (regla FYL Supabase Production Safety): solo authenticated (+ service_role).
-- anon no: el carrito solo existe con sesión.
--
-- Rollback: 421_ROLLBACK_fn_effective_price_batch.sql
-- Verificación: 421_fn_effective_price_batch_tests.sql (solo SELECT)

create or replace function public.fn_effective_price_batch(p_variant_ids uuid[])
returns table(
  variant_id uuid,
  list_price numeric,
  effective_price numeric,
  is_offer boolean
)
language plpgsql
stable
security invoker
set search_path = public, pg_catalog
as $$
begin
  if p_variant_ids is null or coalesce(cardinality(p_variant_ids), 0) = 0 then
    return;
  end if;

  if cardinality(p_variant_ids) > 500 then
    raise exception 'fn_effective_price_batch: máximo 500 variant_ids';
  end if;

  return query
  select
    pv.id as variant_id,
    pv.price as list_price,
    e.ep as effective_price,
    (e.ep is distinct from pv.price) as is_offer
  from public.product_variants pv
  cross join lateral (select public.get_effective_price(pv.id) as ep) e
  where pv.id = any(p_variant_ids);
end;
$$;

comment on function public.fn_effective_price_batch(uuid[]) is
  'Batch de precio vigente por variant_id (máx 500). Envuelve get_effective_price, la misma autoridad que rpc_checkout_cart (335). is_offer = precio efectivo distinto del de lista. Solo lectura.';

revoke all on function public.fn_effective_price_batch(uuid[]) from public, anon;
grant execute on function public.fn_effective_price_batch(uuid[]) to authenticated;
grant execute on function public.fn_effective_price_batch(uuid[]) to service_role;

select pg_notify('pgrst', 'reload schema');
