-- 396: Alta automática de productos en Mercado Libre.
--
-- NEGOCIO CONFIRMADO 2026-10-28: al marcar "Habilitar en Mercado Libre" en /productos, el producto se publica solo
-- y los ítems nuevos salen ACTIVOS. Dos crons, sin IA y sin intervención:
--   * meli-onboard (cada 5 min): toma UN producto habilitado con datos completos y variantes activas sin ítems,
--     crea la guía de talles en ML si falta, calcula el precio de cada color con consultas reales a ML y carga las
--     filas `pending` de meli_listings. Si algo no se puede resolver, lo anota en meli_onboard_issues (la alerta
--     por WhatsApp lee esa tabla) y no publica nada de ese producto.
--   * meli-publish (cada 2 min): publica una fila `pending` por vuelta (lo que ya hacía a mano).
-- Una variante agregada después a un producto ya habilitado se detecta sola (le faltan filas). Cambios de precio de
-- FyL NO se recalculan todavía en ML (pendiente).
-- Estado: aplicada a fyl-core el 2026-10-28.

create table if not exists public.meli_onboard_issues (
  id            uuid primary key default gen_random_uuid(),
  product_id    uuid not null references public.products(id) on delete cascade,
  kind          text not null,
  detail        text,
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  resolved_at   timestamptz,
  notified_at   timestamptz,
  unique (product_id, kind)
);
comment on table public.meli_onboard_issues is
  '396: problemas del alta automática por producto (categoría a revisar, precio fuera de ventana, guía de talles, etc.). resolved_at NULL = abierto. Solo service_role.';
alter table public.meli_onboard_issues enable row level security;
revoke all on public.meli_onboard_issues from public, anon, authenticated;
grant all on public.meli_onboard_issues to service_role;

-- Un producto a dar de alta (o NULL). Excluye los que tienen un problema abierto visto hace menos de 6 horas.
create or replace function public.fn_meli_onboard_next()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  v_p   record;
  v_cat record;
  v_ver integer;
  v_mt  text;
begin
  select p.id, p.name, p.meli_gender, p.meli_brand, p.size_chart_id, p.weight_kg, p.width_cm, p.height_cm, p.length_cm
    into v_p
    from public.products p
   where p.meli_enabled
     and p.category = 'Calzado'
     and p.status = 'active'
     and p.meli_gender is not null
     and coalesce(array_length(public.fn_product_meli_missing(p.id), 1), 0) = 0
     and exists (
       select 1 from public.product_variants v
         join public.variant_sizes s on s.variant_id = v.id
        where v.product_id = p.id and v.active and s.sku is not null and btrim(s.sku) <> ''
          and not exists (select 1 from public.meli_listings l where l.variant_id = v.id and l.size = s.size))
     and not exists (
       select 1 from public.meli_onboard_issues i
        where i.product_id = p.id and i.resolved_at is null and i.last_seen_at > now() - interval '6 hours')
   order by p.created_at
   limit 1;
  if not found then
    return null;
  end if;

  select * into v_cat from public.fn_meli_category_for(v_p.id);
  select s.version, s.measure_type into v_ver, v_mt from public.size_charts s where s.id = v_p.size_chart_id;

  return jsonb_build_object(
    'product_id', v_p.id, 'name', v_p.name, 'gender', v_p.meli_gender,
    'brand', coalesce(nullif(btrim(v_p.meli_brand), ''), 'FYL'),
    'size_chart_id', v_p.size_chart_id, 'size_chart_version', v_ver, 'measure_type', v_mt,
    'weight_g', round(v_p.weight_kg * 1000), 'width_cm', v_p.width_cm, 'height_cm', v_p.height_cm, 'length_cm', v_p.length_cm,
    'ml_category_id', v_cat.ml_category_id, 'category_review', coalesce(v_cat.review, false),
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object('variant_id', v.id, 'size', s.size, 'sku', s.sku, 'price', v.price)
                                order by v.color, s.size), '[]'::jsonb)
        from public.product_variants v
        join public.variant_sizes s on s.variant_id = v.id
       where v.product_id = v_p.id and v.active and s.sku is not null and btrim(s.sku) <> ''
         and not exists (select 1 from public.meli_listings l where l.variant_id = v.id and l.size = s.size))
  );
end;
$fn$;

revoke all on function public.fn_meli_onboard_next() from public, anon, authenticated;
grant execute on function public.fn_meli_onboard_next() to service_role;

-- Disparadores de los crons.
create or replace function public.rpc_meli_onboard_trigger()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions', 'net'
as $function$
begin
  perform net.http_post(
    url := 'https://dtfznewwvsadkorxwzft.supabase.co/functions/v1/meli-onboard',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
end;
$function$;

create or replace function public.rpc_meli_publish_trigger()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions', 'net'
as $function$
begin
  if exists (select 1 from public.meli_listings where status = 'pending' and error is null) then
    perform net.http_post(
      url := 'https://dtfznewwvsadkorxwzft.supabase.co/functions/v1/meli-publish',
      headers := jsonb_build_object('Content-Type', 'application/json'),
      body := '{"process_pending": true}'::jsonb
    );
  end if;
end;
$function$;

revoke all on function public.rpc_meli_onboard_trigger() from public, anon, authenticated;
revoke all on function public.rpc_meli_publish_trigger() from public, anon, authenticated;

select cron.schedule('meli-onboard', '*/5 * * * *', $$select public.rpc_meli_onboard_trigger();$$);
select cron.schedule('meli-publish', '*/2 * * * *', $$select public.rpc_meli_publish_trigger();$$);
