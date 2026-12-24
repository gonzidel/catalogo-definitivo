-- Estado: APLICADA en fyl-core el 2026-12-24. No volver a aplicar.
-- 430: el link de la bio de Instagram no es pauta.
-- Instagram agrega utm_source=ig, utm_medium=social, utm_content=link_in_bio y además fbclid,
-- así que esas visitas quedaban como paid_meta. Los anuncios de Meta llegan con utm_medium=paid.
-- Desde ahora utm_medium=social da 'organic', igual que utm_medium=organic. Un clic con gclid sigue siendo paid_google.
-- No usar utm_medium=social en anuncios.
-- Requiere 428. El 429 está reservado por el PR #57. No envía datos a Meta ni a Google.
-- Rollback: 430_ROLLBACK_attribution_social_organic.sql

begin;

set local lock_timeout = '5s';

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
    when lower(coalesce(p_utm_medium, '')) in ('organic', 'social') then 'organic'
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

-- Corrige solo la etiqueta de canal de lo ya guardado con utm_medium=social.
update public.customer_attribution
   set channel = 'organic'
 where lower(utm_medium) = 'social'
   and channel in ('paid_meta', 'other')
   and coalesce(gclid, '') = '' and coalesce(gbraid, '') = '' and coalesce(wbraid, '') = '';

update public.order_attribution
   set channel = 'organic'
 where lower(utm_medium) = 'social'
   and channel in ('paid_meta', 'other')
   and coalesce(gclid, '') = '' and coalesce(gbraid, '') = '' and coalesce(wbraid, '') = '';

commit;
