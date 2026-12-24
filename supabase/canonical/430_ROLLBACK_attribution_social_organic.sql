-- Rollback de 430: vuelve a la clasificación de canal de la 428.
-- utm_medium=social vuelve a contarse como paid_meta (Meta) u other. No borra datos.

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

update public.customer_attribution
   set channel = public.fn_attribution_channel(utm_source, utm_medium, fbclid, gclid, gbraid, wbraid, referrer)
 where lower(utm_medium) = 'social';

-- order_attribution no guarda referrer; con utm_medium=social no hace falta salvo que falten utm_source y fbclid.
update public.order_attribution
   set channel = public.fn_attribution_channel(utm_source, utm_medium, fbclid, gclid, gbraid, wbraid, null)
 where lower(utm_medium) = 'social';

commit;
