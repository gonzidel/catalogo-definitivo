-- 434: personas que preguntaron por WhatsApp y nunca compraron (decisión del dueño, 24/12/2026).
-- Un solo mecanismo: al encenderlo vacía de a poco la lista acumulada (última charla hace 15 a 60 días) y después
-- sigue con las que van cumpliendo 15 días. Un mensaje por persona. Solo envíos: Gran Resistencia queda afuera.
--
-- NACE APAGADO: wa_reactivacion_settings.consultas_modo = 'off'. Aplicar esta migración no envía nada.
-- Es independiente del automático de clientas (columna modo).
-- Requiere 429, 431, 432 y 433. wa-dispatch v31 ya sirve: todo kind reactivacion_* pasa por fn_wa_reactivacion_revisar.
-- Rollback: 434_ROLLBACK_wa_consultas_sin_compra.sql
begin;

alter table public.wa_reactivacion_settings
  add column if not exists consultas_modo text not null default 'off' check (consultas_modo in ('off', 'live')),
  add column if not exists consultas_dias_min integer not null default 15 check (consultas_dias_min >= 1),
  add column if not exists consultas_dias_max integer not null default 60 check (consultas_dias_max <= 90),
  add column if not exists consultas_tope_diario integer not null default 40 check (consultas_tope_diario >= 0),
  add column if not exists plantilla_consultas text not null default 'consulta_sin_compra_fati';

comment on column public.wa_reactivacion_settings.consultas_tope_diario is
  'Tope de promociones por día contando también las de clientas: el resto del cupo es para consultas sin compra.';

alter table public.wa_outbox drop constraint if exists wa_outbox_kind_check;
alter table public.wa_outbox add constraint wa_outbox_kind_check check (kind in (
  'order_deadline_reached', 'order_expired',
  'meli_publish_error', 'meli_sync_error', 'meli_oversold', 'meli_onboard_issue',
  'reactivacion_primero', 'reactivacion_ultimo', 'reactivacion_piloto', 'reactivacion_prueba',
  'reactivacion_respuesta', 'reactivacion_consulta'));

-- Solo lectura. motivo_exclusion null = le corresponde mensaje.
create or replace function public.fn_wa_consultas_candidatas()
returns table (phone_e164 text, ultima_charla timestamptz, dias integer, motivo_exclusion text)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  with cfg as materialized (select s.* from public.wa_reactivacion_settings s where s.id),
  entradas as materialized (
    select public.fn_wa_phone_e164(x.m->>'from') as phone, x.m->>'to' as linea, x.received_at,
           x.m->>'type' as tipo, x.m ? 'referral' as de_anuncio,
           btrim(regexp_replace(translate(lower(coalesce(x.m->'text'->>'body', '')), 'áéíóúü', 'aeiouu'),
                                '[^a-z0-9ñ]+', ' ', 'g')) as texto
    from (select e.payload->'whatsappInboundMessage' as m, e.received_at
          from public.wa_webhook_events e, cfg
          where e.type = 'whatsapp.inbound_message.received'
            and e.received_at >= now() - make_interval(days => cfg.consultas_dias_max + 30)) x
    where x.m->>'type' is distinct from 'system'
  ),
  salidas as materialized (
    select public.fn_wa_phone_e164(e.payload->'whatsappMessage'->>'to') as phone, max(e.received_at) as at
    from public.wa_webhook_events e, cfg
    where e.type = 'whatsapp.smb.message.echoes'
      and e.received_at >= now() - make_interval(days => cfg.consultas_dias_max + 30)
    group by 1
  ),
  -- Texto precargado del anuncio: llega idéntico, con referral, desde varios teléfonos. Tocar el botón no es preguntar.
  textos_anuncio as (
    select i.texto from entradas i where i.de_anuncio and i.tipo = 'text'
    group by i.texto having count(distinct i.phone) >= 3
  ),
  personas as materialized (
    select i.phone, max(i.received_at) as entrada_at,
           (array_agg(i.linea order by i.received_at desc))[1] as linea,
           bool_or(i.tipo = 'text' and i.texto ~ '\m(precios?|cuanto|cuantos|cuesta|sale|valor|valen?|talles?|numero|color|colores|stock|disponibles?|quedan?|tenes|tienen?|venden|modelos?|catalogo|minim[oa]|envios?|envian|mandan|pagos?|pagar|tarjeta|contrareembolso|reembolso|mayor|mayorista|surtidos?|pedidos?|comprar|compra|promo|oferta|zapas?|zapatillas?|sandalias?|botas?|ojotas?|chatitas?|calzados?|ropa|remeras?|jeans?|vestidos?|interesan?|info|informacion)\M'
                   and not (i.de_anuncio and i.texto in (select t.texto from textos_anuncio t))) as pregunto,
           -- Ya compró, vendía algo o venía al local: no corresponde decirle "nos consultaste".
           bool_or(i.texto ~ '(comprobante|ya (te |le |les )?(pague|transferi|deposite)|hice (un|el) pedido|(soy|era|fui|yo) client[ae]|(les|le|te) (hacia|hice|compre|compraba)|paso a (retirar|buscar)|retirar (del|en el|por el) local|estoy en el local|(voy|ire|paso|pasar|vamos)[a-z ]{0,20} local|apartar|ofrec(emos|iendo|erles?)|reclamo)')
             as revisar
    from entradas i where i.phone is not null group by i.phone
  ),
  en_ventana as materialized (
    select p.*, greatest(p.entrada_at, s.at) as charla_at
    from personas p left join salidas s on s.phone = p.phone cross join cfg
    where p.pregunto
      and greatest(p.entrada_at, s.at) < now() - make_interval(days => cfg.consultas_dias_min)
      and greatest(p.entrada_at, s.at) >= now() - make_interval(days => cfg.consultas_dias_max)
  ),
  fichas as materialized (
    select c.id, public.fn_wa_phone_e164(c.phone) as phone, c.city, c.whatsapp_invalid_at, c.public_sales_customer_id
    from public.customers c where public.fn_wa_phone_e164(c.phone) in (select v.phone from en_ventana v)
  )
  select v.phone, v.charla_at, (now()::date - v.charla_at::date),
    case
      when exists (select 1 from public.wa_bajas b where b.phone_e164 = v.phone and b.activa) then 'baja'
      when v.phone not like '+549%' then 'fuera_de_argentina'
      when exists (select 1 from fichas f where f.phone = v.phone
                   and lower(f.city) ~ '^\s*(resistencia|barranqueras|puerto vilelas|fontana)\s*$')
        or (v.phone like '+549362%' and not exists (select 1 from fichas f where f.phone = v.phone
                                                     and btrim(coalesce(f.city, '')) <> '')) then 'zona_local'
      when exists (select 1 from fichas f where f.phone = v.phone and f.whatsapp_invalid_at is not null)
        then 'whatsapp_invalido'
      -- Cualquier pedido, aunque se haya cancelado: esa persona no es una consulta suelta.
      when exists (select 1 from public.orders o join fichas f on f.id = o.customer_id where f.phone = v.phone)
        then 'tiene_pedido'
      when exists (select 1 from public.public_sales s join fichas f on f.public_sales_customer_id = s.customer_id
                   where f.phone = v.phone and s.voided_at is null)
        or exists (select 1 from public.public_sales s join public.public_sales_customers pc on pc.id = s.customer_id
                   where s.voided_at is null and public.fn_wa_phone_e164(pc.phone) = v.phone) then 'compro_mostrador'
      when exists (select 1 from public.wa_channels ch where ch.phone_e164 = v.phone) then 'linea_propia'
      when v.revisar then 'revisar_a_mano'
      when not exists (select 1 from public.wa_channels ch where ch.phone_e164 = v.linea and ch.owner_key = 'fati')
        then 'otra_linea'
      when exists (select 1 from public.wa_outbox w where w.to_phone_e164 = v.phone
                   and w.kind like 'reactivacion\_%' and w.kind not in ('reactivacion_prueba', 'reactivacion_respuesta')
                   and w.status <> 'skipped') then 'ya_enviado'
    end
  from en_ventana v;
$$;

comment on function public.fn_wa_consultas_candidatas() is
  'Preguntaron por producto o condiciones, no compraron y la charla quedó quieta. Clasifica por palabras: es aproximado.';

create or replace function public.rpc_wa_cron_enqueue_consultas()
returns json
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_cfg  public.wa_reactivacion_settings%rowtype;
  v_hoy  date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_nov  record;
  v_cupo integer;
  v_n    integer;
begin
  select * into v_cfg from public.wa_reactivacion_settings where id;
  if v_cfg.consultas_modo is distinct from 'live' then
    return json_build_object('ok', true, 'insertadas', 0, 'motivo', 'apagado');
  end if;
  if coalesce((select mode from public.wa_settings where id), 'off') = 'off' then
    return json_build_object('ok', true, 'insertadas', 0, 'motivo', 'wa_settings_off');
  end if;
  if extract(isodow from v_hoy) > 5
     or exists (select 1 from public.wa_ai_settings s
                where jsonb_exists(coalesce(to_jsonb(s)->'closed_dates', '[]'::jsonb), v_hoy::text)) then
    return json_build_object('ok', true, 'insertadas', 0, 'motivo', 'dia_no_habil');
  end if;
  if not exists (select 1 from public.wa_channels where owner_key = 'fati' and status = 'connected') then
    return json_build_object('ok', true, 'insertadas', 0, 'motivo', 'linea_desconectada');
  end if;
  select * into v_nov from public.fn_wa_novedades_semana();
  if v_nov.calzado < v_cfg.min_novedades or v_nov.ropa < v_cfg.min_novedades then
    return json_build_object('ok', true, 'insertadas', 0, 'motivo', 'sin_novedades');
  end if;

  select greatest(0, v_cfg.consultas_tope_diario - count(*))::integer into v_cupo
  from public.wa_outbox
  where kind in ('reactivacion_primero', 'reactivacion_ultimo', 'reactivacion_piloto', 'reactivacion_consulta')
    and status <> 'skipped'
    and (created_at at time zone 'America/Argentina/Buenos_Aires')::date = v_hoy;

  -- Primero las charlas más recientes, que son las que más probablemente sigan interesadas.
  insert into public.wa_outbox (kind, channel_owner, to_phone_e164, template_name, template_params,
                                preview_text, status, dedupe_key)
  select 'reactivacion_consulta', 'fati', c.phone_e164, v_cfg.plantilla_consultas, '[]'::jsonb,
         'Hola, soy Fati de FyL 🙌🏻' || E'\n'
         || 'Hace un tiempo nos consultaste por WhatsApp. Puede que lo que buscabas ya no esté, pero siguen entrando modelos nuevos de calzado y ropa.' || E'\n'
         || 'Hacemos envíos a todo el país y podés combinar modelos y talles, desde 1 producto. Contame qué buscás y en qué talle, y te digo qué hay.',
         'queued', 'reactivacion_consulta:' || c.phone_e164 || ':' || c.ultima_charla::date
  from public.fn_wa_consultas_candidatas() c
  where c.motivo_exclusion is null
  order by c.ultima_charla desc, c.phone_e164
  limit v_cupo
  on conflict (dedupe_key) where dedupe_key is not null do nothing;
  get diagnostics v_n = row_count;
  return json_build_object('ok', true, 'insertadas', v_n);
end;
$$;

-- La última revisión antes de enviar mira el interruptor propio de esta campaña.
do $$
declare
  v_def   text := pg_get_functiondef('public.fn_wa_reactivacion_revisar(uuid)'::regprocedure);
  v_viejo text := 'if v_cfg.modo is distinct from ''live'' then';
  v_nuevo text := 'if (case when v_row.kind = ''reactivacion_consulta'' then v_cfg.consultas_modo else v_cfg.modo end) is distinct from ''live'' then';
begin
  if position(v_nuevo in v_def) > 0 then
    return;
  end if;
  if (length(v_def) - length(replace(v_def, v_viejo, ''))) <> length(v_viejo) then
    raise exception '434: fn_wa_reactivacion_revisar cambió; revisar a mano';
  end if;
  execute replace(v_def, v_viejo, v_nuevo);
end $$;

do $$
declare f text;
begin
  foreach f in array array['fn_wa_consultas_candidatas()', 'rpc_wa_cron_enqueue_consultas()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- 9:55 de lunes a viernes (12:55 UTC), después de las clientas, que tienen prioridad en el cupo. Salen desde las 10:00.
select cron.schedule('wa-consultas-enqueue', '55 12 * * 1-5',
                     $cron$SELECT public.rpc_wa_cron_enqueue_consultas();$cron$);

commit;
