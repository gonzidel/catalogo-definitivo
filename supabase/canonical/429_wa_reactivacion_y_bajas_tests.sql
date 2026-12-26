-- 429_wa_reactivacion_y_bajas_tests.sql
-- Ejecutar con 429, 431, 432 y 433 aplicadas.
-- SOLO base de prueba: inserta clientas, pedidos y mensajes ficticios. NO ejecutar en producción.
-- Todo queda dentro de una transacción que termina en ROLLBACK.

begin;

create temp table t_id (k text primary key, id uuid default gen_random_uuid(), tel text);
insert into t_id (k, tel) select k, '+549362900' || lpad(n::text, 4, '0')
from unnest(array['ok45','ok105','dia44','dia60','abierto','charla','baja','piloto','sinnombre','sinlinea',
                  'invalida','devol','mostrador','ficha2','recompro','respondio','local']) with ordinality as x(k, n);

insert into public.customers (id, full_name, phone, kanban_inbox_owner, whatsapp_invalid_at)
select id, case when k = 'sinnombre' then 'GOMEZ LOPEZ' else 'GOMEZ MARIA LAURA' end, tel,
       case when k <> 'sinlinea' then 'fati' end, case when k = 'invalida' then now() end
from t_id;
-- segunda ficha con el mismo teléfono y una compra reciente
insert into public.customers (id, full_name, phone) select gen_random_uuid(), 'Laura Gomez', substr(tel, 5) from t_id where k = 'ficha2';
update public.customers set city = case when phone = (select tel from t_id where k = 'local') then 'Resistencia' else 'Villa Angela' end where phone like '%362900%';

insert into public.orders (customer_id, status, sent_at, created_at)
select id, 'sent', now() - make_interval(days => d), now() - make_interval(days => d + 3)
from t_id, lateral (select case k when 'ok105' then 105 when 'dia44' then 44 when 'dia60' then 60
                                  when 'piloto' then 106 when 'respondio' then 106 else 46 end as d) x;
insert into public.orders (customer_id, status) select id, 'active' from t_id where k = 'abierto';
insert into public.orders (customer_id, status, updated_at) select id, 'devolución', now() - interval '5 days' from t_id where k = 'devol';
insert into public.orders (customer_id, status, sent_at) select id, 'sent', now() - interval '2 days' from t_id where k = 'recompro';
insert into public.orders (customer_id, status, sent_at)
select c.id, 'sent', now() - interval '3 days' from public.customers c join t_id t on t.k = 'ficha2' and c.phone = substr(t.tel, 5);
insert into public.public_sales_customers (id, phone) select id, substr(tel, 5) from t_id where k = 'mostrador';
insert into public.public_sales (customer_id, created_at, sale_number, total_amount)
select id, now() - interval '1 day', 'T1', 1 from t_id where k = 'mostrador';

-- Charla: escribió hace 20 días a la línea de Ani (ok45) y hace 5 (charla).
insert into public.wa_webhook_events (event_id, type, payload, received_at)
select 'in-' || k, 'whatsapp.inbound_message.received',
       jsonb_build_object('whatsappInboundMessage', jsonb_build_object('from', tel, 'to', '+5493625172874', 'type', 'text',
                          'text', jsonb_build_object('body', 'hola, dar de baja el pedido'))),
       now() - case when k = 'charla' then interval '5 days' else interval '20 days' end
from t_id where k in ('ok45', 'charla', 'respondio');
insert into public.wa_webhook_events (event_id, type, payload, received_at)
select 'baja-1', 'whatsapp.inbound_message.received',
       jsonb_build_object('whatsappInboundMessage', jsonb_build_object('from', tel, 'to', '+5493624866768', 'type', 'button',
                          'button', jsonb_build_object('text', 'No recibir más', 'payload', 'x'))), now() - interval '30 days'
from t_id where k = 'baja';
insert into public.wa_outbox (kind, channel_owner, to_phone_e164, template_name, status, created_at)
select 'reactivacion_piloto', 'fati', tel, 'recuperacion_fati', 'read', now() - interval '40 days' from t_id where k in ('piloto', 'respondio');

insert into public.products (id, handle, name, category, status, last_published_at)
select gen_random_uuid(), 'h' || n, 'Prod429 ' || n, case when n <= 2 then 'Calzado' else 'Ropa' end, 'active', now() - interval '1 day'
from generate_series(1, 4) n;
insert into public.publication_events (product_id, published_at) select id, now() - interval '1 day' from public.products where name like 'Prod429 %';

create function pg_temp.espera(p_que text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception '429 FAIL: %', p_que; end if;
  raise notice '429 OK: %', p_que;
end $$;
create function pg_temp.motivo(p_k text) returns text language sql as $$
  select coalesce((select coalesce(c.motivo_exclusion, 'enviar:' || c.kind) from public.fn_wa_reactivacion_candidatas() c
                   join t_id t on t.tel = c.phone_e164 where t.k = p_k), 'fuera')
$$;

select pg_temp.espera('motivo ' || k || ' = ' || esperado || ' (dio ' || pg_temp.motivo(k) || ')', pg_temp.motivo(k) = esperado)
from (values ('ok45', 'enviar:reactivacion_primero'), ('ok105', 'enviar:reactivacion_ultimo'), ('dia44', 'fuera'), ('dia60', 'fuera'),
             ('abierto', 'pedido_abierto'), ('charla', 'charla_reciente'), ('baja', 'baja'), ('piloto', 'promo_reciente'), ('respondio', 'enviar:reactivacion_ultimo'),
             ('sinnombre', 'sin_nombre_claro'), ('sinlinea', 'sin_linea'), ('invalida', 'whatsapp_invalido'),
             ('devol', 'devolucion_reciente'), ('mostrador', 'fuera'), ('ficha2', 'fuera'), ('recompro', 'fuera'), ('local', 'zona_local')) v(k, esperado);

-- Textos de baja
select pg_temp.espera('baja reconoce ' || t, public.fn_wa_es_pedido_de_baja(t))
from unnest(array['BAJA', ' baja. ', 'No recibir más', 'No recibir promociones', 'Stop!']) t;
select pg_temp.espera('baja ignora ' || t, not public.fn_wa_es_pedido_de_baja(t))
from unnest(array['dar de baja el pedido', 'es baja la plataforma?', '', 'trabaja']) t;
select pg_temp.espera('pedir la baja de un pedido no registra baja', not exists (select 1 from public.wa_bajas b join t_id t on t.tel = b.phone_e164 where t.k = 'ok45'));

-- Nombres
select pg_temp.espera('nombre ' || n || ' -> ' || coalesce(public.fn_wa_nombre_pila(n), 'null'), public.fn_wa_nombre_pila(n) is not distinct from e)
from (values ('GOMEZ MARIA LAURA', 'Maria'), ('Martin Rocío', 'Rocío'), ('MARTIN PEREZ', 'Martin'), ('SOSA (Las Palmas)', null), ('laura-x', 'Laura')) v(n, e);

-- Apagado no encola
select pg_temp.espera('nace apagado', (select modo from public.wa_reactivacion_settings) = 'off');
select pg_temp.espera('apagado no encola', (public.rpc_wa_cron_enqueue_reactivacion()->>'motivo') = 'apagado');

update public.wa_settings set mode = 'live';
update public.wa_reactivacion_settings set modo = 'live', min_novedades = 3;
do $$
declare v json; v_habil boolean := extract(isodow from (now() at time zone 'America/Argentina/Buenos_Aires')) < 6;
begin
  if not v_habil then raise notice '429: fin de semana, no se prueba el encolado'; return; end if;
  update public.wa_ai_settings set closed_dates = array[(now() at time zone 'America/Argentina/Buenos_Aires')::date];
  perform pg_temp.espera('feriado no encola', public.rpc_wa_cron_enqueue_reactivacion()->>'motivo' = 'dia_no_habil');
  update public.wa_ai_settings set closed_dates = '{}';
  perform pg_temp.espera('sin novedades no encola', public.rpc_wa_cron_enqueue_reactivacion()->>'motivo' = 'sin_novedades');
  update public.wa_reactivacion_settings set min_novedades = 2, tope_diario = 1;
  perform pg_temp.espera('respeta el tope diario', (public.rpc_wa_cron_enqueue_reactivacion()->>'insertadas')::int = 1);
  update public.wa_reactivacion_settings set tope_diario = 25;
  perform pg_temp.espera('encola el resto', (public.rpc_wa_cron_enqueue_reactivacion()->>'insertadas')::int = 2);
  perform pg_temp.espera('no repite', (public.rpc_wa_cron_enqueue_reactivacion()->>'insertadas')::int = 0);
  perform pg_temp.espera('línea y plantilla de Ani para quien habla con Ani', exists (
    select 1 from public.wa_outbox w join t_id t on t.tel = w.to_phone_e164 where t.k = 'ok45'
      and w.channel_owner = 'ani' and w.template_name = 'recuperacion_ani'
      and w.template_params = '[{"name":"nombre","text":"Maria"}]'));
  perform pg_temp.espera('revisión final deja pasar', (select public.fn_wa_reactivacion_revisar(w.id) from public.wa_outbox w join t_id t on t.tel = w.to_phone_e164 where t.k = 'ok45') is null);

  -- Compra en el mostrador después de encolada (se anula para seguir con los otros casos)
  insert into public.public_sales_customers (id, phone) select id, substr(tel, 5) from t_id where k = 'ok45';
  insert into public.public_sales (customer_id, created_at, sale_number, total_amount)
  select id, now() + interval '1 second', 'T2', 1 from t_id where k = 'ok45';
  perform pg_temp.espera('una compra de mostrador frena lo ya encolado', (select public.fn_wa_reactivacion_revisar(w.id) from public.wa_outbox w join t_id t on t.tel = w.to_phone_e164 where t.k = 'ok45') = 'compra_reciente');
  update public.public_sales set voided_at = now() where sale_number = 'T2';
  perform pg_temp.espera('una venta anulada no frena', (select public.fn_wa_reactivacion_revisar(w.id) from public.wa_outbox w join t_id t on t.tel = w.to_phone_e164 where t.k = 'ok45') is null);

  -- Toca "No recibir más" después de encolada
  insert into public.wa_webhook_events (event_id, type, payload, received_at)
  select 'baja-2', 'whatsapp.inbound_message.received', jsonb_build_object('whatsappInboundMessage',
    jsonb_build_object('from', tel, 'to', '+5493625172874', 'type', 'button', 'button', jsonb_build_object('text', 'No recibir más'))), now() - interval '1 minute'
  from t_id where k = 'ok45';
  perform pg_temp.espera('la baja frena lo ya encolado', (select public.fn_wa_reactivacion_revisar(w.id) from public.wa_outbox w join t_id t on t.tel = w.to_phone_e164 where t.k = 'ok45') = 'baja');

  update public.wa_reactivacion_settings set modo = 'off';
  perform pg_temp.espera('apagar frena lo ya encolado', (select public.fn_wa_reactivacion_revisar(w.id) from public.wa_outbox w join t_id t on t.tel = w.to_phone_e164 where t.k = 'ok105') = 'apagado');
end $$;

-- Preferencias de WhatsApp: stop y resume
insert into public.wa_webhook_events (event_id, type, payload)
select 'pref-' || v, 'whatsapp.user.preferences', jsonb_build_object('whatsappUserPreference',
  jsonb_build_object('contactPhoneNumber', '+5493629009999', 'category', 'marketing_messages', 'value', v)) from unnest(array['stop']) v;
select pg_temp.espera('stop registra', (select activa from public.wa_bajas where phone_e164 = '+5493629009999'));
insert into public.wa_webhook_events (event_id, type, payload)
values ('pref-resume', 'whatsapp.user.preferences', '{"whatsappUserPreference":{"contactPhoneNumber":"+5493629009999","category":"marketing_messages","value":"resume"}}');
select pg_temp.espera('resume reactiva', (select not activa from public.wa_bajas where phone_e164 = '+5493629009999'));

-- Un error en el registro de bajas no puede perder el mensaje entrante
alter table public.wa_bajas rename to wa_bajas_x;
insert into public.wa_webhook_events (event_id, type, payload)
values ('rota', 'whatsapp.inbound_message.received', '{"whatsappInboundMessage":{"from":"+5493629009998","type":"text","text":{"body":"BAJA"}}}');
select pg_temp.espera('si falla la baja, el mensaje se guarda igual', exists (select 1 from public.wa_webhook_events where event_id = 'rota'));
alter table public.wa_bajas_x rename to wa_bajas;

-- El bot: retenido con la campaña, activo sin ella
delete from public.wa_webhook_events;
insert into public.wa_webhook_events (event_id, type, payload, received_at)
select 'bot-' || k, 'whatsapp.inbound_message.received', jsonb_build_object('whatsappInboundMessage',
  jsonb_build_object('from', tel, 'to', '+5493624866768', 'type', 'text', 'text', jsonb_build_object('body', 'hola'))), now() - interval '5 minutes'
from t_id where k in ('dia44', 'dia60');
insert into public.wa_outbox (kind, channel_owner, to_phone_e164, template_name, status, created_at)
select 'reactivacion_piloto', 'fati', tel, 'recuperacion_fati', 'delivered', now() - interval '2 days' from t_id where k = 'dia60';
select pg_temp.espera('el bot solo toma el chat sin campaña',
  (select array_agg(last_event_id) from public.rpc_wa_ai_pending_turns(now() - interval '1 day')) = array['bot-dia44']);

-- Prueba con número propio
do $$
declare v_id uuid;
begin
  begin
    perform public.rpc_wa_reactivacion_prueba('3629008888', 'fati', 'Prueba');
    raise exception '429 FAIL: aceptó un número que no es de prueba';
  exception when others then
    if sqlerrm like '429 FAIL%' then raise; end if;
  end;
  update public.wa_reactivacion_settings set telefonos_prueba = array['+5493629008888'];
  v_id := public.rpc_wa_reactivacion_prueba('3629008888', 'fati', 'Prueba');
  perform pg_temp.espera('prueba apta aun apagado', public.fn_wa_reactivacion_revisar(v_id) is null);
end $$;

-- Tope de avisos de pedidos y permisos
select pg_temp.espera('el tope de pedidos no cuenta promociones',
  pg_get_functiondef('public.rpc_wa_cron_enqueue_expiry_events()'::regprocedure) like '%kind NOT LIKE ''reactivacion%');
select pg_temp.espera('sin acceso público a ' || f, not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'))
from unnest(array['public.fn_wa_reactivacion_candidatas()', 'public.rpc_wa_cron_enqueue_reactivacion()',
  'public.fn_wa_reactivacion_revisar(uuid)', 'public.rpc_wa_reactivacion_prueba(text,text,text)', 'public.rpc_wa_ai_pending_turns(timestamptz,integer,integer)']) f;
select pg_temp.espera('anon no lee bajas', not has_table_privilege('anon', 'public.wa_bajas', 'select'));

rollback;
