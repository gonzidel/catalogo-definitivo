-- 384: Renovación automática del token de Mercado Libre.
-- Cron cada 30 min -> Edge Function meli-token-refresh. La función solo renueva si
-- al access token le quedan menos de 90 minutos, así que llamarla de más no hace nada.
-- Estado: aplicado a fyl-core el 2026-10-27 (en la base figura como 380_meli_token_refresh_cron; renumerado a 384 en el repo porque 380 ya lo usa arq05_fase1_admin_pricing_rpcs).

alter table public.meli_oauth_tokens
  add column if not exists last_refresh_error    text,
  add column if not exists last_refresh_error_at timestamptz;

comment on column public.meli_oauth_tokens.last_refresh_error is
  '384: último error de renovación (solo el código de ML, sin tokens). invalid_grant = hay que volver a autorizar la app.';

create or replace function public.rpc_meli_token_refresh_trigger()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions', 'net'
as $function$
begin
  perform net.http_post(
    url := 'https://dtfznewwvsadkorxwzft.supabase.co/functions/v1/meli-token-refresh',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
end;
$function$;

revoke all on function public.rpc_meli_token_refresh_trigger() from public, anon, authenticated;

select cron.schedule(
  'meli-token-refresh',
  '*/30 * * * *',
  $$select public.rpc_meli_token_refresh_trigger();$$
);
