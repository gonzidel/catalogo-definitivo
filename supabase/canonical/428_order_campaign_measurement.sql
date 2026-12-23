-- 428: medición interna de pedidos por campaña publicitaria.
-- No envía eventos a Meta ni a Google Ads.
-- No aplicar en producción sin aprobación explícita del SQL exacto.
-- Requiere public.customer_attribution y public.fn_register_attribution (migración 404, ya presentes en fyl-core).
-- Rollback: 428_ROLLBACK_order_campaign_measurement.sql

begin;

-- Si orders está ocupada, falla y no deja nada a medias, en vez de frenar la carga de pedidos.
set local lock_timeout = '5s';

alter table public.customer_attribution
  add column if not exists gclid text,
  add column if not exists gbraid text,
  add column if not exists wbraid text;

comment on column public.customer_attribution.gclid is
  'Identificador de clic de Google Ads. Se guarda separado de gbraid y wbraid.';

create table if not exists public.order_attribution (
  order_id uuid primary key references public.orders(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete set null,
  order_source text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  fbclid text,
  gclid text,
  gbraid text,
  wbraid text,
  channel text,
  attribution_seen_at timestamptz,
  attached_at timestamptz not null default now()
);

comment on table public.order_attribution is
  'Copia de la atribución publicitaria vigente de la clienta al crear un pedido web (orders.source = customer). No cambia si después llega otro clic.';

create index if not exists order_attribution_campaign_idx
  on public.order_attribution (utm_source, utm_campaign);
create index if not exists order_attribution_customer_idx
  on public.order_attribution (customer_id);

alter table public.order_attribution enable row level security;

revoke all on table public.order_attribution from public, anon, authenticated;
grant select on table public.order_attribution to authenticated;
grant select, insert, update, delete on table public.order_attribution to service_role;

drop policy if exists order_attribution_admin_select on public.order_attribution;
create policy order_attribution_admin_select
  on public.order_attribution
  for select
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- utm_source=app_android lo agrega el manifest de la app instalada en cada apertura (nj/app/manifest.ts).
-- No es un clic publicitario: sin esta excepción, abrir la app borraría la campaña guardada.
create or replace function public.fn_attribution_is_advertising(
  p_utm_source text,
  p_utm_campaign text,
  p_fbclid text,
  p_gclid text,
  p_gbraid text,
  p_wbraid text
)
returns boolean
language sql
immutable
set search_path = public
as $$
  select lower(trim(coalesce(p_utm_source, ''))) not in ('', 'app_android')
      or coalesce(p_utm_campaign, '') <> ''
      or coalesce(p_fbclid, '') <> ''
      or coalesce(p_gclid, '') <> ''
      or coalesce(p_gbraid, '') <> ''
      or coalesce(p_wbraid, '') <> '';
$$;

revoke all on function public.fn_attribution_is_advertising(text, text, text, text, text, text) from public, anon, authenticated;

-- utm_medium=organic (ficha de Google, link de la bio) no es pauta, aunque la fuente sea Google o Meta.
create or replace function public.fn_attribution_channel(
  p_utm_source text,
  p_utm_medium text,
  p_fbclid text,
  p_gclid text,
  p_gbraid text,
  p_wbraid text,
  p_referrer text
)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when coalesce(p_gclid, '') <> ''
      or coalesce(p_gbraid, '') <> ''
      or coalesce(p_wbraid, '') <> ''
      then 'paid_google'
    when lower(coalesce(p_utm_medium, '')) = 'organic' then 'organic'
    when lower(coalesce(p_utm_source, '')) in ('google', 'googleads', 'google_ads', 'adwords')
      then 'paid_google'
    when coalesce(p_fbclid, '') <> ''
      or lower(coalesce(p_utm_source, '')) in ('facebook', 'fb', 'ig', 'instagram', 'meta')
      then 'paid_meta'
    when coalesce(p_utm_source, '') <> '' then 'other'
    when coalesce(p_referrer, '') <> '' then 'referral'
    else 'direct'
  end;
$$;

revoke all on function public.fn_attribution_channel(text, text, text, text, text, text, text) from public, anon, authenticated;

-- Guarda el último toque publicitario de la clienta.
-- Una visita sin campaña no reemplaza una campaña ya guardada.
-- Una campaña posterior reemplaza la anterior para los pedidos que se creen después.
create or replace function public.fn_register_attribution(p jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_customer uuid;
  v_created timestamptz;
  v_first timestamptz;
  v_incoming_ad boolean;
begin
  if v_uid is null then return false; end if;

  begin
    v_first := nullif(p->>'first_seen_at', '')::timestamptz;
  exception when others then
    v_first := null;
  end;

  select l.customer_id into v_customer
    from public.customer_auth_links l
   where l.auth_user_id = v_uid
   order by l.linked_at desc nulls last
   limit 1;

  if v_customer is null then
    select c.id into v_customer from public.customers c where c.id = v_uid;
  end if;
  if v_customer is null then return false; end if;

  select created_at into v_created from public.customers where id = v_customer;

  v_incoming_ad := public.fn_attribution_is_advertising(
    p->>'utm_source', p->>'utm_campaign', p->>'fbclid', p->>'gclid', p->>'gbraid', p->>'wbraid'
  );

  insert into public.customer_attribution (
    customer_id, first_seen_at, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    fbclid, gclid, gbraid, wbraid, fbc, fbp, landing_url, referrer, channel,
    is_existing_customer, captured_by
  ) values (
    v_customer, v_first,
    left(p->>'utm_source', 100), left(p->>'utm_medium', 100), left(p->>'utm_campaign', 200),
    left(p->>'utm_content', 200), left(p->>'utm_term', 200),
    left(p->>'fbclid', 300), left(p->>'gclid', 300), left(p->>'gbraid', 300), left(p->>'wbraid', 300),
    left(p->>'fbc', 300), left(p->>'fbp', 300),
    left(p->>'landing_url', 500), left(p->>'referrer', 500),
    public.fn_attribution_channel(
      p->>'utm_source', p->>'utm_medium', p->>'fbclid', p->>'gclid', p->>'gbraid', p->>'wbraid', p->>'referrer'
    ),
    (v_first is not null and v_created < v_first - interval '1 day'),
    'web'
  )
  on conflict (customer_id) do update set
    first_seen_at = excluded.first_seen_at,
    utm_source = excluded.utm_source,
    utm_medium = excluded.utm_medium,
    utm_campaign = excluded.utm_campaign,
    utm_content = excluded.utm_content,
    utm_term = excluded.utm_term,
    fbclid = excluded.fbclid,
    gclid = excluded.gclid,
    gbraid = excluded.gbraid,
    wbraid = excluded.wbraid,
    fbc = coalesce(excluded.fbc, public.customer_attribution.fbc),
    fbp = coalesce(excluded.fbp, public.customer_attribution.fbp),
    landing_url = excluded.landing_url,
    referrer = excluded.referrer,
    channel = excluded.channel,
    registered_at = now()
  where v_incoming_ad;

  return true;
end;
$$;

revoke all on function public.fn_register_attribution(jsonb) from public, anon;
grant execute on function public.fn_register_attribution(jsonb) to authenticated;

create or replace function public.fn_attach_order_attribution(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_attr public.customer_attribution%rowtype;
begin
  select id, customer_id, source, created_at
    into v_order
    from public.orders
   where id = p_order_id;

  if v_order.id is null then return; end if;
  if coalesce(v_order.source, 'customer') <> 'customer' then return; end if;

  select * into v_attr
    from public.customer_attribution
   where customer_id = v_order.customer_id;

  if v_attr.customer_id is null then return; end if;

  insert into public.order_attribution (
    order_id, customer_id, order_source,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    fbclid, gclid, gbraid, wbraid, channel, attribution_seen_at
  ) values (
    v_order.id, v_order.customer_id, coalesce(v_order.source, 'customer'),
    v_attr.utm_source, v_attr.utm_medium, v_attr.utm_campaign, v_attr.utm_content, v_attr.utm_term,
    v_attr.fbclid, v_attr.gclid, v_attr.gbraid, v_attr.wbraid, v_attr.channel,
    coalesce(v_attr.first_seen_at, v_attr.registered_at)
  )
  on conflict (order_id) do nothing;
end;
$$;

revoke all on function public.fn_attach_order_attribution(uuid) from public, anon, authenticated;

create or replace function public.fn_order_attribution_on_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    perform public.fn_attach_order_attribution(new.id);
  exception when others then
    raise warning 'order_attribution_failed order_id=% sqlstate=%', new.id, sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.fn_order_attribution_on_insert() from public, anon, authenticated;

drop trigger if exists trg_order_attribution_on_insert on public.orders;
create trigger trg_order_attribution_on_insert
  after insert on public.orders
  for each row
  execute function public.fn_order_attribution_on_insert();

-- Si la atribución se guarda después de crear el pedido, completa pedidos web
-- de esa clienta creados desde el toque registrado y que todavía no tienen copia.
create or replace function public.fn_order_attribution_after_customer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  begin
    for r in
      select o.id
        from public.orders o
       where o.customer_id = new.customer_id
         and coalesce(o.source, 'customer') = 'customer'
         and o.created_at >= coalesce(new.first_seen_at, new.registered_at)
         and not exists (
           select 1 from public.order_attribution oa where oa.order_id = o.id
         )
    loop
      perform public.fn_attach_order_attribution(r.id);
    end loop;
  exception when others then
    raise warning 'order_attribution_backfill_failed customer_id=% sqlstate=%', new.customer_id, sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.fn_order_attribution_after_customer() from public, anon, authenticated;

drop trigger if exists trg_order_attribution_after_customer on public.customer_attribution;
create trigger trg_order_attribution_after_customer
  after insert or update on public.customer_attribution
  for each row
  execute function public.fn_order_attribution_after_customer();

create or replace view public.vw_campaign_order_measurement
with (security_invoker = true)
as
select
  coalesce(o.source, 'customer') as order_source,
  coalesce(oa.channel, 'sin_atribucion') as channel,
  coalesce(nullif(oa.utm_source, ''), '(sin utm_source)') as utm_source,
  coalesce(nullif(oa.utm_medium, ''), '(sin utm_medium)') as utm_medium,
  coalesce(nullif(oa.utm_campaign, ''), '(sin utm_campaign)') as utm_campaign,
  count(*) as pedidos_creados,
  count(*) filter (
    where o.status not in ('cancelled', 'expired', 'devolución')
      and (o.closed_at is not null or o.status in ('closed', 'sent'))
  ) as pedidos_cerrados,
  count(*) filter (
    where o.payment_confirmed_at is not null
      and o.status not in ('cancelled', 'expired', 'devolución')
  ) as pedidos_con_pago_confirmado,
  count(*) filter (
    where o.status in ('cancelled', 'expired', 'devolución')
  ) as pedidos_cancelados_vencidos_o_devueltos,
  coalesce(sum(o.total_amount) filter (
    where o.status not in ('cancelled', 'expired', 'devolución')
      and (o.closed_at is not null or o.status in ('closed', 'sent'))
  ), 0) as importe_pedidos_cerrados,
  coalesce(sum(o.total_amount) filter (
    where o.payment_confirmed_at is not null
      and o.status not in ('cancelled', 'expired', 'devolución')
  ), 0) as importe_con_pago_confirmado,
  -- Venta según el dueño (23/12/2026): pedido cerrado y enviado.
  -- 'devolución' conserva sent_at, por eso se cuenta aparte y no entra acá.
  count(*) filter (
    where o.status = 'sent' and o.sent_at is not null
  ) as pedidos_enviados,
  coalesce(sum(o.total_amount) filter (
    where o.status = 'sent' and o.sent_at is not null
  ), 0) as importe_pedidos_enviados
from public.orders o
left join public.order_attribution oa on oa.order_id = o.id
group by 1, 2, 3, 4, 5;

comment on view public.vw_campaign_order_measurement is
  'Pedidos creados, cerrados, enviados y con payment_confirmed_at por campaña y origen. pedidos_enviados (status sent con sent_at) es la definición de venta confirmada por el dueño el 23/12/2026. payment_confirmed_at no es esa definición (ADS-M2).';

revoke all on public.vw_campaign_order_measurement from public, anon;
grant select on public.vw_campaign_order_measurement to authenticated;
grant select on public.vw_campaign_order_measurement to service_role;

commit;
