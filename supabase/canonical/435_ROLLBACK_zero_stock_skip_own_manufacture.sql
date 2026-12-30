-- 435_ROLLBACK_zero_stock_skip_own_manufacture.sql
-- Vuelve a la versión 250: el ✕ también vacía el talle en FYL.

create or replace function public.rpc_admin_zero_variant_size_stock(
  p_variant_id    uuid,
  p_size          text,
  p_order_item_id uuid default null
)
returns json
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid          uuid;
  v_size_norm    text;
  v_product_id   uuid;
  v_row          record;
  v_total_before int := 0;
  v_zeroed_rows  int := 0;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'rpc_admin_zero_variant_size_stock: no autenticado';
  end if;
  if not exists (select 1 from public.admins where user_id = v_uid) then
    raise exception 'rpc_admin_zero_variant_size_stock: solo administradores';
  end if;

  if p_variant_id is null then
    raise exception 'rpc_admin_zero_variant_size_stock: variant_id requerido';
  end if;

  v_size_norm := trim(coalesce(p_size, ''));
  if v_size_norm = '' then
    raise exception 'rpc_admin_zero_variant_size_stock: size requerido';
  end if;
  if v_size_norm ~ '^\d+(\.\d+)?$' then
    v_size_norm := split_part(v_size_norm, '.', 1);
  end if;

  select product_id into v_product_id
  from public.product_variants
  where id = p_variant_id;

  if not found then
    raise exception 'rpc_admin_zero_variant_size_stock: variante % no encontrada', p_variant_id;
  end if;

  for v_row in
    select vsws.id, vsws.warehouse_id, vsws.stock_qty
    from public.variant_size_warehouse_stock vsws
    where vsws.variant_id = p_variant_id
      and trim(coalesce(vsws.size::text, '')) = v_size_norm
    order by vsws.warehouse_id
    for update
  loop
    if coalesce(v_row.stock_qty, 0) <= 0 then
      continue;
    end if;

    v_total_before := v_total_before + v_row.stock_qty;

    update public.variant_size_warehouse_stock
    set stock_qty = 0, updated_at = now()
    where id = v_row.id;

    perform public.log_stock_change(
      v_product_id,
      p_variant_id,
      v_size_norm,
      v_row.warehouse_id,
      'adjustment',
      v_row.stock_qty,
      0,
      null,
      null,
      concat_ws(' | ',
        'Ajuste manual admin: sin stock real confirmado (botón ✕)',
        case when p_order_item_id is not null then 'order_item_id:' || p_order_item_id::text end
      )
    );

    v_zeroed_rows := v_zeroed_rows + 1;
  end loop;

  return json_build_object(
    'ok', true,
    'variant_id', p_variant_id,
    'size', v_size_norm,
    'zeroed_rows', v_zeroed_rows,
    'total_before', v_total_before
  );
end;
$$;

SELECT pg_notify('pgrst', 'reload schema');
