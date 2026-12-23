-- Rollback de 428_order_campaign_measurement.sql.
-- Restaura fn_register_attribution al comportamiento first-touch de 404.
-- Borra order_attribution y la vista de medición.
-- No borra customer_attribution ni sus filas. Quita las columnas de Google agregadas por 428.

drop view if exists public.vw_campaign_order_measurement;

drop trigger if exists trg_order_attribution_after_customer on public.customer_attribution;
drop trigger if exists trg_order_attribution_on_insert on public.orders;

drop function if exists public.fn_order_attribution_after_customer();
drop function if exists public.fn_order_attribution_on_insert();
drop function if exists public.fn_attach_order_attribution(uuid);

drop table if exists public.order_attribution;

create or replace function public.fn_register_attribution(p jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_customer uuid;
  v_created  timestamptz;
  v_first    timestamptz;
begin
  if v_uid is null then return false; end if;

  begin
    v_first := nullif(p->>'first_seen_at','')::timestamptz;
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

  insert into public.customer_attribution (
    customer_id, first_seen_at, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    fbclid, fbc, fbp, landing_url, referrer, channel, is_existing_customer, captured_by
  ) values (
    v_customer, v_first,
    left(p->>'utm_source',100), left(p->>'utm_medium',100), left(p->>'utm_campaign',200),
    left(p->>'utm_content',200), left(p->>'utm_term',200),
    left(p->>'fbclid',300), left(p->>'fbc',300), left(p->>'fbp',300),
    left(p->>'landing_url',500), left(p->>'referrer',500),
    case
      when coalesce(p->>'fbclid','') <> ''
        or lower(coalesce(p->>'utm_source','')) in ('facebook','fb','ig','instagram','meta') then 'paid_meta'
      when coalesce(p->>'utm_source','') <> '' then 'other'
      when coalesce(p->>'referrer','') <> '' then 'referral'
      else 'direct'
    end,
    (v_first is not null and v_created < v_first - interval '1 day'),
    'web'
  )
  on conflict (customer_id) do nothing;

  return true;
end;
$$;

revoke all on function public.fn_register_attribution(jsonb) from public, anon;
grant execute on function public.fn_register_attribution(jsonb) to authenticated;

drop function if exists public.fn_attribution_channel(text, text, text, text, text, text, text);
drop function if exists public.fn_attribution_is_advertising(text, text, text, text, text, text);

alter table public.customer_attribution
  drop column if exists gclid,
  drop column if exists gbraid,
  drop column if exists wbraid;
