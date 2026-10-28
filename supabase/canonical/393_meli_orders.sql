-- 393: Ventas de Mercado Libre -> venta de mostrador en FyL (descuenta stock con trazabilidad).
--
-- NEGOCIO CONFIRMADO 2026-10-27:
--   * Cada pedido pagado de ML se registra como venta de mostrador (rpc_create_public_sale) a nombre de una
--     cuenta administradora dedicada del negocio (meli_settings.sales_user_id = fylgestion01@gmail.com).
--   * Importe = precio de FyL de cada variante (product_variants.price), NO el precio publicado en ML: lo que se cobra
--     de verdad, descontadas cuotas, comisión y envío, es ese importe.
--   * Si hay stock en FyL se descuenta normalmente. Si no hay stock y el producto es "a demanda" (fabricado por FyL)
--     se registra como venta sin stock con motivo. Si no hay stock y es de stock real, NO se crea la venta: queda
--     registrada como 'oversold' para cancelarla a mano en ML.
--   * Si ML cancela el pedido, se anula la venta (rpc_void_public_sale es idempotente) y el stock vuelve.
--   * Idempotente: un pedido de ML se registra una sola vez (ml_order_id único).
-- Impersonación: rpc_create_public_sale exige auth.uid() de un admin; la función fn_meli_register_sale fija ese claim
-- SOLO dentro de su transacción y SOLO para el usuario configurado. Ejecutable únicamente por service_role.
-- Estado: aplicada a fyl-core el 2026-10-27.

alter table public.meli_settings add column if not exists sales_user_id uuid;
comment on column public.meli_settings.sales_user_id is '393: administrador a cuyo nombre se registran las ventas de Mercado Libre.';

update public.meli_settings s
   set sales_user_id = a.user_id
  from public.admins a
  join auth.users u on u.id = a.user_id
 where s.id and u.email = 'fylgestion01@gmail.com' and s.sales_user_id is null;

create table if not exists public.meli_orders (
  id          uuid primary key default gen_random_uuid(),
  ml_order_id text not null unique,
  status      text not null check (status in ('registered', 'voided', 'oversold', 'ignored', 'error')),
  sale_id     uuid,
  total       numeric(15,2),
  detail      jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.meli_orders is '393: pedidos de Mercado Libre vistos por el webhook y su venta de mostrador asociada.';
alter table public.meli_orders enable row level security;
revoke all on public.meli_orders from public, anon, authenticated;
grant all on public.meli_orders to service_role;

-- p_lines: [{"ml_item_id": "MLA...", "qty": 1}, ...]
create or replace function public.fn_meli_register_sale(p_ml_order_id text, p_lines jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  v_existing record;
  v_uid      uuid;
  v_line     jsonb;
  v_l        record;
  v_qty      integer;
  v_avail    integer;
  v_mode     text;
  v_items    jsonb := '[]'::jsonb;
  v_total    numeric(15,2) := 0;
  v_unknown  integer := 0;
  v_known    integer := 0;
  v_item     jsonb;
  v_res      json;
  v_sale_id  uuid;
begin
  if p_ml_order_id is null or btrim(p_ml_order_id) = '' then
    raise exception 'ml_order_id obligatorio';
  end if;

  select * into v_existing from public.meli_orders where ml_order_id = p_ml_order_id;
  if found and v_existing.status in ('registered', 'voided', 'oversold', 'ignored') then
    return jsonb_build_object('status', v_existing.status, 'sale_id', v_existing.sale_id, 'replay', true);
  end if;

  for v_line in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    v_qty := greatest(coalesce((v_line->>'qty')::int, 0), 0);
    select l.variant_id, l.size, l.sku, pv.price, pv.color, p.name as pname
      into v_l
      from public.meli_listings l
      join public.product_variants pv on pv.id = l.variant_id
      join public.products p on p.id = pv.product_id
     where l.ml_item_id = v_line->>'ml_item_id' and l.status = 'published';
    if not found or v_qty = 0 then
      v_unknown := v_unknown + 1;
      continue;
    end if;
    v_known := v_known + 1;

    v_avail := coalesce(public.fn_sellable_qty(v_l.variant_id, v_l.size), 0);
    v_mode  := public.fn_meli_stock_mode((select product_id from public.product_variants where id = v_l.variant_id));
    v_item := jsonb_build_object(
      'variant_id', v_l.variant_id, 'size', v_l.size, 'qty', v_qty, 'price', v_l.price,
      'product_name', v_l.pname || ' ' || coalesce(v_l.color, '') || ' ' || v_l.size || ' (Mercado Libre)'
    );
    if v_avail < v_qty then
      if v_mode = 'on_demand' then
        v_item := v_item || jsonb_build_object('sell_without_stock', true, 'sell_without_stock_reason', 'Mercado Libre: fabricación a demanda');
      else
        insert into public.meli_orders (ml_order_id, status, detail)
        values (p_ml_order_id, 'oversold', jsonb_build_object('sku', v_l.sku, 'qty', v_qty, 'available', v_avail))
        on conflict (ml_order_id) do update set status = 'oversold', detail = excluded.detail, updated_at = now();
        return jsonb_build_object('status', 'oversold', 'sku', v_l.sku, 'qty', v_qty, 'available', v_avail);
      end if;
    end if;
    v_items := v_items || jsonb_build_array(v_item);
    v_total := v_total + (v_l.price * v_qty);
  end loop;

  if v_known = 0 then
    insert into public.meli_orders (ml_order_id, status, detail)
    values (p_ml_order_id, 'ignored', jsonb_build_object('reason', 'sin_items_gestionados'))
    on conflict (ml_order_id) do update set status = 'ignored', updated_at = now();
    return jsonb_build_object('status', 'ignored');
  end if;

  select sales_user_id into v_uid from public.meli_settings where id;
  if v_uid is null or not exists (select 1 from public.admins where user_id = v_uid) then
    raise exception 'meli_settings.sales_user_id no es un administrador valido';
  end if;
  perform set_config('request.jwt.claim.sub', v_uid::text, true);

  v_res := public.rpc_create_public_sale(v_items, null, 'Mercado Libre pedido ' || p_ml_order_id, false, v_total);

  perform set_config('request.jwt.claim.sub', '', true);

  v_sale_id := coalesce((v_res->>'sale_id')::uuid, (v_res->>'id')::uuid);
  insert into public.meli_orders (ml_order_id, status, sale_id, total, detail)
  values (p_ml_order_id, 'registered', v_sale_id, v_total, jsonb_build_object('items', v_items, 'unknown_lines', v_unknown))
  on conflict (ml_order_id) do update
    set status = 'registered', sale_id = excluded.sale_id, total = excluded.total, detail = excluded.detail, updated_at = now();
  return jsonb_build_object('status', 'registered', 'sale_id', v_sale_id, 'total', v_total);
end;
$fn$;

create or replace function public.fn_meli_void_sale(p_ml_order_id text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  v_o record;
begin
  select * into v_o from public.meli_orders where ml_order_id = p_ml_order_id for update;
  if not found then
    insert into public.meli_orders (ml_order_id, status, detail) values (p_ml_order_id, 'ignored', jsonb_build_object('reason', 'cancelado_sin_registro'));
    return jsonb_build_object('status', 'ignored');
  end if;
  if v_o.status <> 'registered' or v_o.sale_id is null then
    return jsonb_build_object('status', v_o.status, 'noop', true);
  end if;
  perform public.rpc_void_public_sale(v_o.sale_id);
  update public.meli_orders set status = 'voided', updated_at = now() where id = v_o.id;
  return jsonb_build_object('status', 'voided', 'sale_id', v_o.sale_id);
end;
$fn$;

revoke all on function public.fn_meli_register_sale(text, jsonb) from public, anon, authenticated;
revoke all on function public.fn_meli_void_sale(text) from public, anon, authenticated;
grant execute on function public.fn_meli_register_sale(text, jsonb) to service_role;
grant execute on function public.fn_meli_void_sale(text) to service_role;

notify pgrst, 'reload schema';
