-- 432: respuesta fija cuando la clienta toca "Pedir por WhatsApp" en un mensaje de reactivación (429).
-- Decisión del dueño (24/12/2026): sale en el momento, firma la misma línea y después sigue la persona, no el bot.
-- Requiere 429 y wa-dispatch con soporte de kind 'reactivacion_respuesta' (desplegar ANTES).
-- Rollback: 432_ROLLBACK_wa_respuesta_pedir_por_whatsapp.sql
begin;

alter table public.wa_outbox drop constraint if exists wa_outbox_kind_check;
alter table public.wa_outbox add constraint wa_outbox_kind_check check (kind in (
  'order_deadline_reached', 'order_expired',
  'meli_publish_error', 'meli_sync_error', 'meli_oversold', 'meli_onboard_issue',
  'reactivacion_primero', 'reactivacion_ultimo', 'reactivacion_piloto', 'reactivacion_prueba',
  'reactivacion_respuesta'));

-- La respuesta no es una promoción: no cuenta para las esperas de 30 y 60 días.
do $$
declare
  v_def   text := pg_get_functiondef('public.fn_wa_reactivacion_candidatas()'::regprocedure);
  v_viejo text := 'w.kind <> ''reactivacion_prueba''';
  v_nuevo text := 'w.kind not in (''reactivacion_prueba'', ''reactivacion_respuesta'')';
begin
  if position(v_nuevo in v_def) > 0 then
    return;
  end if;
  if (length(v_def) - length(replace(v_def, v_viejo, ''))) <> length(v_viejo) then
    raise exception '432: fn_wa_reactivacion_candidatas cambió; revisar a mano';
  end if;
  execute replace(v_def, v_viejo, v_nuevo);
end $$;

create or replace function public.fn_wa_reactivacion_revisar(p_outbox_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  v_row public.wa_outbox%rowtype;
  v_cfg public.wa_reactivacion_settings%rowtype;
begin
  select * into v_row from public.wa_outbox where id = p_outbox_id;
  select * into v_cfg from public.wa_reactivacion_settings where id;
  if v_row.id is null or v_row.kind not like 'reactivacion\_%' then
    return 'fila_invalida';
  end if;
  if coalesce((select mode from public.wa_settings where id), 'off') = 'off' then
    return 'wa_settings_off';
  end if;
  -- 432: contesta algo que ella pidió, así que una baja de promociones no la frena.
  if v_row.kind = 'reactivacion_respuesta' then
    if v_row.created_at < now() - interval '30 minutes' then
      return 'demorado';
    end if;
    if exists (select 1 from public.wa_webhook_events e
               where e.type = 'whatsapp.smb.message.echoes' and e.received_at >= v_row.created_at
                 and public.fn_wa_phone_e164(e.payload->'whatsappMessage'->>'to') = v_row.to_phone_e164) then
      return 'ya_atendida';
    end if;
    return null;
  end if;
  if exists (select 1 from public.wa_bajas b where b.phone_e164 = v_row.to_phone_e164 and b.activa) then
    return 'baja';
  end if;
  if v_row.created_at < now() - interval '8 hours' then
    return 'demorado';
  end if;
  if v_row.kind = 'reactivacion_prueba' then
    return case when exists (select 1 from unnest(v_cfg.telefonos_prueba) t
                             where public.fn_wa_phone_e164(t) = v_row.to_phone_e164)
                then null else 'no_es_telefono_de_prueba' end;
  end if;
  if v_cfg.modo is distinct from 'live' then
    return 'apagado';
  end if;
  if exists (select 1 from public.customers c where public.fn_wa_phone_e164(c.phone) = v_row.to_phone_e164
             and c.whatsapp_invalid_at is not null) then
    return 'whatsapp_invalido';
  end if;
  if exists (select 1 from public.orders o join public.customers c on c.id = o.customer_id
             where public.fn_wa_phone_e164(c.phone) = v_row.to_phone_e164
               and (o.status not in ('sent', 'closed', 'cancelled', 'expired', 'devolución')
                    or o.created_at >= v_row.created_at)) then
    return 'pedido_abierto';
  end if;
  if exists (select 1 from public.public_sales s
             where s.voided_at is null and s.created_at >= v_row.created_at
               and (exists (select 1 from public.public_sales_customers pc
                            where pc.id = s.customer_id and public.fn_wa_phone_e164(pc.phone) = v_row.to_phone_e164)
                    or exists (select 1 from public.customers c
                               where c.public_sales_customer_id = s.customer_id
                                 and public.fn_wa_phone_e164(c.phone) = v_row.to_phone_e164))) then
    return 'compra_reciente';
  end if;
  if exists (select 1 from public.wa_webhook_events e
             where e.type in ('whatsapp.inbound_message.received', 'whatsapp.smb.message.echoes')
               and e.received_at >= v_row.created_at
               and v_row.to_phone_e164 in (
                 public.fn_wa_phone_e164(e.payload->'whatsappInboundMessage'->>'from'),
                 public.fn_wa_phone_e164(e.payload->'whatsappMessage'->>'to'))) then
    return 'charla_reciente';
  end if;
  return null;
end;
$$;

create or replace function public.fn_wa_responder_pedir()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_msg   jsonb := new.payload->'whatsappInboundMessage';
  v_phone text := public.fn_wa_phone_e164(v_msg->>'from');
  v_promo public.wa_outbox%rowtype;
begin
  if v_phone is null or lower(btrim(v_msg->'button'->>'text')) is distinct from 'pedir por whatsapp' then
    return null;
  end if;

  select w.* into v_promo
  from public.wa_outbox w
  join public.wa_channels ch on ch.owner_key = w.channel_owner and ch.phone_e164 = v_msg->>'to'
  where w.to_phone_e164 = v_phone and w.kind like 'reactivacion\_%' and w.kind <> 'reactivacion_respuesta'
    and w.status in ('sending', 'sent', 'delivered', 'read')
  order by w.created_at desc
  limit 1;
  if v_promo.id is null then
    return null;
  end if;

  -- Una sola respuesta por promoción, aunque toque el botón varias veces.
  insert into public.wa_outbox (kind, channel_owner, to_phone_e164, customer_name, template_name,
                                preview_text, status, dedupe_key)
  values ('reactivacion_respuesta', v_promo.channel_owner, v_phone, v_promo.customer_name, 'texto_libre',
          case v_promo.channel_owner
            when 'ani' then '¡Genial! Páseme el artículo y el talle, o una captura, y le confirmo si queda.'
            else '¡Genial! Pasame el artículo y el talle, o una captura, y te confirmo si queda.' end,
          'queued', 'reactivacion_respuesta:' || v_promo.id)
  on conflict (dedupe_key) where dedupe_key is not null do nothing;
  if found then
    perform public.rpc_wa_dispatch_trigger();
  end if;
  return null;
exception when others then
  -- Nunca voltear el INSERT del webhook: se perdería el mensaje entrante entero.
  raise warning 'fn_wa_responder_pedir: evento % sin procesar: %', new.event_id, sqlerrm;
  return null;
end;
$$;

revoke all on function public.fn_wa_responder_pedir() from public, anon, authenticated;
grant execute on function public.fn_wa_responder_pedir() to service_role;

drop trigger if exists trg_wa_responder_pedir on public.wa_webhook_events;
create trigger trg_wa_responder_pedir
  after insert on public.wa_webhook_events
  for each row
  when (new.type = 'whatsapp.inbound_message.received'
        and new.payload->'whatsappInboundMessage'->>'type' = 'button')
  execute function public.fn_wa_responder_pedir();

-- Promociones a las 10:00 (decisión del dueño, 24/12/2026): se encolan 9:50 (12:50 UTC) y salen con el despacho de
-- las 10:00, 20 por tanda cada 15 minutos. Es horario de atención y queda buena parte del día para contestar.
select cron.schedule('wa-reactivacion-enqueue', '50 12 * * 1-5',
                     $cron$SELECT public.rpc_wa_cron_enqueue_reactivacion();$cron$);

commit;
