-- SOLO base de prueba, con 429 a 434 aplicadas. Todo termina en ROLLBACK.
begin;
create function pg_temp.espera(n text, ok boolean) returns text language sql as
$$ select case when ok then 'OK    ' else 'ERROR ' end || n $$;
create temp table l as select owner_key, phone_e164 from public.wa_channels;
create function pg_temp.escribe(tel text, dias int, texto text, anuncio boolean default false, linea text default 'fati')
returns void language sql as $$
  insert into public.wa_webhook_events (event_id, type, payload, received_at)
  values (gen_random_uuid()::text, 'whatsapp.inbound_message.received', jsonb_build_object('whatsappInboundMessage',
    jsonb_build_object('from', tel, 'to', (select phone_e164 from l where owner_key = linea), 'type', 'text',
                       'text', jsonb_build_object('body', texto))
    || case when anuncio then '{"referral":{"x":1}}'::jsonb else '{}'::jsonb end), now() - make_interval(days => dias)) $$;
create function pg_temp.motivo(tel text) returns text language sql as $$
  select coalesce((select coalesce(motivo_exclusion, 'enviar') from public.fn_wa_consultas_candidatas() where phone_e164 = tel), 'no_esta') $$;

-- Tres teléfonos con el mismo texto de anuncio; la 03 además pregunta por su cuenta.
select pg_temp.escribe('+549379555000' || n, 20, '¿Tienen catálogo para ver los productos?', true) from generate_series(1, 3) n;
select pg_temp.escribe('+5493795550003', 20, 'Y cuánto sale el envío a Goya?');
select pg_temp.escribe('+5493795550004', 20, 'Hola buen día');
select pg_temp.escribe('+5493795550005', 14, 'tenes sandalias en 38?');
select pg_temp.escribe('+5493795550006', 61, 'tenes sandalias en 38?');
select pg_temp.escribe('+5493625550007', 20, 'tenes sandalias en 38?');
select pg_temp.escribe('+5493625550008', 20, 'tenes sandalias en 38?');
select pg_temp.escribe('+5493795550009', 20, 'tenes sandalias en 38?', false, 'ani');
select pg_temp.escribe('+5493795550010', 20, 'precio? voy a ir hasta el local');
select pg_temp.escribe('+5493795550011', 20, 'cual es el minimo?');
select pg_temp.escribe('+5493795550012', 20, 'cual es el minimo?');
select pg_temp.escribe('+5493795550013', 20, 'cual es el minimo?');
select pg_temp.escribe('+5493795550014', 30, 'cual es el minimo?');
insert into public.wa_webhook_events (event_id, type, payload, received_at) values (gen_random_uuid()::text,
  'whatsapp.smb.message.echoes', '{"whatsappMessage":{"to":"+5493795550014"}}', now() - interval '3 days');
insert into public.customers (id, full_name, phone, city) values
  ('00000000-0000-0000-0000-000000434008', 'A', '+5493625550008', 'Machagai'),
  ('00000000-0000-0000-0000-000000434012', 'B', '+5493795550012', 'Goya');
insert into public.orders (customer_id, status) values ('00000000-0000-0000-0000-000000434012', 'cancelled');
insert into public.wa_bajas (phone_e164, origen) values ('+5493795550013', 'manual');

select pg_temp.espera('solo botón de anuncio queda afuera', pg_temp.motivo('+5493795550001') = 'no_esta');
select pg_temp.espera('anuncio y además preguntó', pg_temp.motivo('+5493795550003') = 'enviar');
select pg_temp.espera('solo saludo queda afuera', pg_temp.motivo('+5493795550004') = 'no_esta');
select pg_temp.espera('14 días todavía no', pg_temp.motivo('+5493795550005') = 'no_esta');
select pg_temp.espera('61 días ya no', pg_temp.motivo('+5493795550006') = 'no_esta');
select pg_temp.espera('362 sin ficha es zona local', pg_temp.motivo('+5493625550007') = 'zona_local');
select pg_temp.espera('362 con ciudad de afuera entra', pg_temp.motivo('+5493625550008') = 'enviar');
select pg_temp.espera('línea de Ani no recibe a Fati', pg_temp.motivo('+5493795550009') = 'otra_linea');
select pg_temp.espera('retira en el local', pg_temp.motivo('+5493795550010') = 'revisar_a_mano');
select pg_temp.espera('preguntó el mínimo', pg_temp.motivo('+5493795550011') = 'enviar');
select pg_temp.espera('ya tuvo pedido', pg_temp.motivo('+5493795550012') = 'tiene_pedido');
select pg_temp.espera('baja', pg_temp.motivo('+5493795550013') = 'baja');
select pg_temp.espera('Fati le escribió hace poco', pg_temp.motivo('+5493795550014') = 'no_esta');

update public.wa_settings set mode = 'live';
select pg_temp.espera('nace apagado', (public.rpc_wa_cron_enqueue_consultas()->>'motivo') = 'apagado');
update public.wa_reactivacion_settings set consultas_modo = 'live', consultas_tope_diario = 2;
insert into public.products (id, handle, name, category, status, last_published_at)
select gen_random_uuid(), 'q' || n, 'Prod434 ' || n, case when n <= 2 then 'Calzado' else 'Ropa' end, 'active', now() - interval '1 day' from generate_series(1, 4) n;
insert into public.publication_events (product_id, published_at) select id, now() - interval '1 day' from public.products where name like 'Prod434 %';
create temp table res as select public.rpc_wa_cron_enqueue_consultas() r;
select pg_temp.espera('respeta tope (o día no hábil): ' || r::text, coalesce(r->>'motivo', '') = 'dia_no_habil' or (r->>'insertadas')::int = 2) from res;
select pg_temp.espera('segunda corrida no agrega', (public.rpc_wa_cron_enqueue_consultas()->>'insertadas')::int = 0);
select pg_temp.espera('el envío pasa la revisión con clientas en off', public.fn_wa_reactivacion_revisar(id) is null)
from public.wa_outbox where kind = 'reactivacion_consulta';
update public.wa_reactivacion_settings set consultas_tope_diario = 40;
select public.rpc_wa_cron_enqueue_consultas();
select pg_temp.espera('una sola vez por persona', count(*) = count(distinct to_phone_e164) and count(*) in (0, 3)) from public.wa_outbox where kind = 'reactivacion_consulta';
update public.wa_reactivacion_settings set consultas_modo = 'off', modo = 'live';
select pg_temp.espera('su interruptor lo frena', public.fn_wa_reactivacion_revisar(id) = 'apagado') from public.wa_outbox where kind = 'reactivacion_consulta';
rollback;
