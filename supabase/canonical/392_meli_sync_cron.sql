-- 392: Sincronización automática de Mercado Libre (estado y cantidad de cada ítem publicado).
-- Cron cada 5 min -> Edge Function meli-sync, que compara fn_meli_desired_state (390) con lo que hay en ML y corrige.
-- Columnas nuevas de meli_listings: last_synced_at (rotación de ítems), sync_error (último problema),
-- last_desired_qty (stock de FyL visto en la última sincronización; evita volver a subir una cantidad que ML ya bajó por una venta).
-- Estado: aplicada a fyl-core el 2026-10-27.

alter table public.meli_listings
  add column if not exists last_synced_at   timestamptz,
  add column if not exists sync_error       text,
  add column if not exists last_desired_qty integer;

comment on column public.meli_listings.last_synced_at is '392: última vez que meli-sync revisó este ítem.';
comment on column public.meli_listings.sync_error is '392: último problema de sincronización (NULL = sin problemas).';
comment on column public.meli_listings.last_desired_qty is '392: cantidad deseada calculada por FyL en la última sincronización.';

create or replace function public.rpc_meli_sync_trigger()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions', 'net'
as $function$
begin
  perform net.http_post(
    url := 'https://dtfznewwvsadkorxwzft.supabase.co/functions/v1/meli-sync',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
end;
$function$;

revoke all on function public.rpc_meli_sync_trigger() from public, anon, authenticated;

select cron.schedule('meli-sync', '*/5 * * * *', $$select public.rpc_meli_sync_trigger();$$);
