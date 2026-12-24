-- SOLO base de prueba, con 429, 431 y 432 aplicadas. Todo termina en ROLLBACK.
begin;
create function pg_temp.espera(n text, ok boolean) returns text language sql as
$$ select case when ok then 'OK    ' else 'ERROR ' end || n $$;
create function pg_temp.toca(tel text, linea text, texto text) returns void language sql as $$
  insert into public.wa_webhook_events (event_id, type, payload, received_at)
  values (gen_random_uuid()::text, 'whatsapp.inbound_message.received', jsonb_build_object('whatsappInboundMessage',
    jsonb_build_object('from', tel, 'to', linea, 'type', 'button', 'button', jsonb_build_object('text', texto))), now()) $$;
update public.wa_settings set mode = 'live';
insert into public.wa_outbox (kind, channel_owner, to_phone_e164, customer_name, template_name, status) values
  ('reactivacion_primero', 'fati', '+5493629990001', 'Laura', 'x', 'delivered'),
  ('reactivacion_piloto', 'ani', '+5493629990002', 'Ana', 'x', 'read'),
  ('reactivacion_primero', 'fati', '+5493629990003', 'Eva', 'x', 'failed');
create temp table l as select owner_key, phone_e164 from public.wa_channels;
select pg_temp.toca('+5493629990001', (select phone_e164 from l where owner_key='fati'), 'Pedir por WhatsApp');
select pg_temp.toca('+5493629990001', (select phone_e164 from l where owner_key='fati'), 'Pedir por WhatsApp');
select pg_temp.toca('+5493629990002', (select phone_e164 from l where owner_key='ani'), 'Pedir por WhatsApp');
select pg_temp.toca('+5493629990003', (select phone_e164 from l where owner_key='fati'), 'Pedir por WhatsApp');
select pg_temp.toca('+5493629990004', (select phone_e164 from l where owner_key='fati'), 'Pedir por WhatsApp');
select pg_temp.toca('+5493629990002', (select phone_e164 from l where owner_key='ani'), 'No recibir promociones');
create temp view r as select * from public.wa_outbox where kind = 'reactivacion_respuesta';
select pg_temp.espera('dos toques, una respuesta', (select count(*) from r where to_phone_e164 = '+5493629990001') = 1);
select pg_temp.espera('Fati vosea', (select preview_text from r where to_phone_e164 = '+5493629990001') like '%Pasame%');
select pg_temp.espera('Ani trata de usted', (select preview_text from r where to_phone_e164 = '+5493629990002') like '%Páseme%');
select pg_temp.espera('sin promo entregada no responde', not exists (select 1 from r where to_phone_e164 in ('+5493629990003', '+5493629990004')));
select pg_temp.espera('la baja se registra igual', exists (select 1 from public.wa_bajas where phone_e164 = '+5493629990002' and activa));
select pg_temp.espera('la baja no frena la respuesta', public.fn_wa_reactivacion_revisar(id) is null) from r where to_phone_e164 = '+5493629990002';
select pg_temp.espera('la baja sigue frenando promociones', public.fn_wa_reactivacion_revisar(id) = 'baja') from public.wa_outbox where kind = 'reactivacion_piloto' and to_phone_e164 = '+5493629990002';
insert into public.wa_webhook_events (event_id, type, payload, received_at)
values (gen_random_uuid()::text, 'whatsapp.smb.message.echoes', jsonb_build_object('whatsappMessage', jsonb_build_object('to', '+5493629990001', 'from', (select phone_e164 from l where owner_key='fati'))), now());
select pg_temp.espera('si ya contestó la persona, no sale', public.fn_wa_reactivacion_revisar(id) = 'ya_atendida') from r where to_phone_e164 = '+5493629990001';
update public.wa_outbox set created_at = now() - interval '31 minutes' where to_phone_e164 = '+5493629990002' and kind = 'reactivacion_respuesta';
select pg_temp.espera('vieja no sale', public.fn_wa_reactivacion_revisar(id) = 'demorado') from r where to_phone_e164 = '+5493629990002';
select pg_temp.espera('no cuenta como promoción', pg_get_functiondef('public.fn_wa_reactivacion_candidatas()'::regprocedure) like '%not in (''reactivacion_prueba'', ''reactivacion_respuesta'')%');
rollback;
