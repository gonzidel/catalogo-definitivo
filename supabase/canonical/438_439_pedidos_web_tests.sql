-- Pruebas de 438 y 439. MUTAN: correr SOLO en una base local de prueba, nunca en producción.
-- Todo va en una transacción que termina en ROLLBACK. Corta en la primera falla.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.igual(p_que text, p_real text, p_esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_real IS DISTINCT FROM p_esperado THEN
    RAISE EXCEPTION 'FALLA %: dio [%], se esperaba [%]', p_que, p_real, p_esperado;
  END IF;
  RAISE NOTICE 'ok  %', p_que;
END $$;
CREATE FUNCTION pg_temp.intentar(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN 'ok'; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END $$;
CREATE SEQUENCE pg_temp.tel;
CREATE FUNCTION pg_temp.pedido(p_vence timestamptz, p_transporte text DEFAULT 'SEDE', p_item text DEFAULT 'picked',
  p_notes text DEFAULT NULL, p_source text DEFAULT 'customer', p_linea text DEFAULT NULL, p_nombre text DEFAULT 'Clienta Prueba',
  p_deferred boolean DEFAULT false, p_ciudad text DEFAULT 'Formosa', p_status text DEFAULT 'closing_soon')
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE c uuid; t uuid; o uuid;
BEGIN
  INSERT INTO customers (id, full_name, phone, province, city, kanban_inbox_owner)
  VALUES (gen_random_uuid(), p_nombre, '37049' || lpad(nextval('pg_temp.tel')::text, 5, '0'),
          CASE p_ciudad WHEN 'Resistencia' THEN 'Chaco' ELSE 'Formosa' END, p_ciudad, p_linea) RETURNING id INTO c;
  IF p_transporte IS NOT NULL THEN
    INSERT INTO transports (name) VALUES (p_transporte) RETURNING id INTO t;
  END IF;
  INSERT INTO orders (customer_id, status, notes, transport_id, source, dismantle_at, expires_at, local_deferred_pickup, order_number)
  VALUES (c, p_status, p_notes, t, p_source, p_vence, p_vence - interval '2 days', p_deferred, 'T' || c) RETURNING id INTO o;
  INSERT INTO order_items (order_id, status) VALUES (o, p_item);
  RETURN o;
END $$;
CREATE FUNCTION pg_temp.cerrar(o uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.intentar(format('select public.rpc_close_order(%L)', o)) $$;
CREATE FUNCTION pg_temp.pedir(o uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text; BEGIN
  PERFORM set_config('t.uid', (SELECT customer_id::text FROM orders WHERE id = o), true);
  r := pg_temp.intentar(format('select public.rpc_customer_request_close(%L)', o));
  PERFORM set_config('t.uid', '00000000-0000-0000-0000-0000000000ad', true);
  RETURN r; END $$;
INSERT INTO admins VALUES ('00000000-0000-0000-0000-0000000000ad');
SELECT set_config('t.uid', '00000000-0000-0000-0000-0000000000ad', true);

-- ---------- 438: cierre ----------
SELECT pg_temp.igual('cerrar antes del plazo', pg_temp.cerrar(pg_temp.pedido(now() + interval '1 hour')), 'ok');
SELECT pg_temp.igual('cerrar 1 h después del plazo', pg_temp.cerrar(pg_temp.pedido(now() - interval '1 hour')), 'ok');
SELECT pg_temp.igual('cerrar 10 días después', pg_temp.cerrar(pg_temp.pedido(now() - interval '10 days')), 'Pedido vencido');
CREATE FUNCTION pg_temp.limite(p_vence text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE o uuid := pg_temp.pedido(p_vence::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires');
BEGIN RETURN (public.fn_order_close_limit_at(o) AT TIME ZONE 'America/Argentina/Buenos_Aires')::text; END $$;
SELECT pg_temp.igual('límite: ' || v.q, pg_temp.limite(v.vence), v.e) FROM (VALUES
  ('vence martes, avisa miércoles', '2027-01-12 17:00', '2027-01-14 12:00:00'),
  ('vence jueves, avisa viernes', '2027-01-14 17:00', '2027-01-18 12:00:00'),
  ('vence viernes, avisa sábado', '2027-01-15 17:00', '2027-01-18 12:00:00'),
  ('vence 31/12, avisa sábado 2/1', '2026-12-31 17:00', '2027-01-04 12:00:00')) v(q, vence, e);
SELECT pg_temp.igual('cerrar status expired', pg_temp.cerrar(pg_temp.pedido(now() - interval '1 hour', p_status => 'expired')), 'Pedido vencido');
SELECT pg_temp.igual('retiro diferido sin gracia', pg_temp.cerrar(pg_temp.pedido(now() - interval '1 minute', p_deferred => true)), 'Pedido vencido');
SELECT pg_temp.igual('cerrar sin plazo', pg_temp.cerrar(pg_temp.pedido(NULL)), 'ok');
SELECT pg_temp.igual('cerrar con reservado sigue frenado',
  (pg_temp.cerrar(pg_temp.pedido(now() - interval '1 hour', p_item => 'reserved')) LIKE 'No se puede cerrar%')::text, 'true');
SELECT pg_temp.igual('retiro común con cierre pedido, 3 días después',
  pg_temp.cerrar(pg_temp.pedido(now() - interval '3 days', 'Retira Local', p_notes => '{"customer_requested_close": true}')), 'ok');
SELECT pg_temp.igual('notes que no es JSON no rompe', pg_temp.cerrar(pg_temp.pedido(now() - interval '1 hour', p_notes => 'texto suelto')), 'ok');
SELECT pg_temp.igual('clienta pide cerrar en gracia', pg_temp.pedir(pg_temp.pedido(now() - interval '2 hours')), 'ok');
SELECT pg_temp.igual('clienta pide cerrar pasada la gracia', pg_temp.pedir(pg_temp.pedido(now() - interval '10 days')), 'Pedido vencido');

-- ---------- 438: mantenimiento ----------
CREATE TEMP TABLE m AS SELECT * FROM (VALUES
  ('envío en gracia', pg_temp.pedido(now() - interval '5 hours'), 'closing_soon'),
  ('envío pasada la gracia', pg_temp.pedido(now() - interval '10 days'), 'expired'),
  ('retiro común con cierre pedido', pg_temp.pedido(now() - interval '10 days', 'Retira Local', p_notes => '{"customer_requested_close":true}'), 'closing_soon'),
  ('retiro común sin cierre pedido', pg_temp.pedido(now() - interval '10 days', 'Retira Local'), 'expired'),
  ('diferido', pg_temp.pedido(now() - interval '1 minute', p_deferred => true), 'expired')) v(que, id, espera);
SELECT public.rpc_orders_daily_maintenance();
SELECT pg_temp.igual('mantenimiento: ' || m.que, o.status, m.espera) FROM m JOIN orders o USING (id);

-- ---------- 438: feriado y motivos ----------
SELECT pg_temp.igual('25/12 + 7 cae en feriado y pasa al lunes 4/1',
  (public.fn_compute_order_deadline('2026-12-25 12:00-03', 7) AT TIME ZONE 'America/Argentina/Buenos_Aires')::text, '2027-01-04 17:00:00');
CREATE TEMP TABLE d AS SELECT pg_temp.pedido(now() - interval '2 days', p_status => 'expired') AS id;
SELECT pg_temp.igual('motivo inválido no desarma', (pg_temp.intentar(format('select public.rpc_admin_dismantle_order(%L, ''x'')', id)) LIKE '%check constraint%')::text, 'true') FROM d;
SELECT pg_temp.igual('otro sin detalle', pg_temp.intentar(format('select public.rpc_admin_dismantle_order(%L, ''otro'', '' '')', id)), 'Contá qué pasó') FROM d;
SELECT pg_temp.igual('el pedido sigue vivo', (SELECT count(*)::text FROM orders JOIN d USING (id)), '1');
SELECT pg_temp.igual('desarma con motivo', pg_temp.intentar(format('select public.rpc_admin_dismantle_order(%L, ''no_respondio'')', id)), 'ok') FROM d;
SELECT pg_temp.igual('motivo queda y pedido no', (SELECT r.reason || r.units || (SELECT count(*) FROM orders o WHERE o.id = d.id)
  FROM order_dismantle_reasons r JOIN d ON d.id = r.order_id), 'no_respondio10');
SELECT pg_temp.igual('desarmar dos veces no duplica', pg_temp.intentar(format('select public.rpc_admin_dismantle_order(%L, ''no_respondio'')', id)), 'ok') FROM d;
SELECT pg_temp.igual('un solo motivo', (SELECT count(*)::text FROM order_dismantle_reasons), '1');
SELECT set_config('t.uid', gen_random_uuid()::text, true);
SELECT pg_temp.igual('no admin', pg_temp.intentar('select public.rpc_admin_dismantle_order(gen_random_uuid(), ''otro'', ''x'')'), 'Solo administradores pueden desarmar pedidos');

-- ---------- 439: a quién y cuándo ----------
DELETE FROM orders;
CREATE FUNCTION pg_temp.ar(t text) RETURNS timestamptz LANGUAGE sql AS $$ SELECT t::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires' $$;
CREATE FUNCTION pg_temp.toca(o uuid, t text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT c.kind || coalesce('/' || c.motivo_exclusion, '') FROM public.fn_wa_pedidos_web_candidatas(pg_temp.ar(t)) c WHERE c.order_id = o), '-') $$;
CREATE TEMP TABLE p AS SELECT pg_temp.pedido(pg_temp.ar('2027-01-12 17:00')) AS mar, pg_temp.pedido(pg_temp.ar('2027-01-11 17:00')) AS lun,
  pg_temp.pedido(pg_temp.ar('2027-01-15 17:00')) AS vie, pg_temp.pedido(pg_temp.ar('2027-01-04 17:00')) AS post_feriado,
  pg_temp.pedido(pg_temp.ar('2026-12-31 17:00')) AS fin_anio;
SELECT pg_temp.igual(v.q, pg_temp.toca(v.o, v.t), v.e) FROM p, LATERAL (VALUES
  ('vence martes, lunes 10:00', p.mar, '2027-01-11 10:00', 'pedido_por_vencer'),
  ('vence martes, lunes 9:45', p.mar, '2027-01-11 09:45', '-'),
  ('vence martes, lunes 13:00', p.mar, '2027-01-11 13:00', '-'),
  ('vence martes, viernes 10:00', p.mar, '2027-01-08 10:00', '-'),
  ('vence martes, martes 10:00', p.mar, '2027-01-12 10:00', '-'),
  ('vence martes, miércoles 9:45', p.mar, '2027-01-13 09:45', '-'),
  ('vence martes, miércoles 10:00', p.mar, '2027-01-13 10:00', 'pedido_en_gracia'),
  ('vence martes, jueves 10:00', p.mar, '2027-01-14 10:00', '-'),
  ('vence lunes, viernes 10:00', p.lun, '2027-01-08 10:00', 'pedido_por_vencer'),
  ('vence lunes, sábado y domingo', p.lun, '2027-01-09 10:00', '-'),
  ('vence viernes, sábado 10:00', p.vie, '2027-01-16 10:00', 'pedido_en_gracia'),
  ('vence 31/12, feriado 1/1', p.fin_anio, '2027-01-01 10:00', '-'),
  ('vence 31/12, sábado 2/1', p.fin_anio, '2027-01-02 10:00', 'pedido_en_gracia'),
  ('vence lunes 4/1, jueves 31/12', p.post_feriado, '2026-12-31 10:00', 'pedido_por_vencer'),
  ('vence lunes 4/1, feriado 1/1', p.post_feriado, '2027-01-01 10:00', '-')) v(q, o, t, e);

CREATE FUNCTION pg_temp.pl(o uuid, t text) RETURNS text LANGUAGE sql AS $$
  SELECT c.plantilla || '/' || coalesce(c.dia, '-') FROM public.fn_wa_pedidos_web_candidatas(pg_temp.ar(t)) c WHERE c.order_id = o $$;
SELECT pg_temp.igual('dice mañana', pg_temp.pl(mar, '2027-01-11 10:00'), 'pedido_por_vencer_fati/mañana'),
  pg_temp.igual('el viernes dice el lunes', pg_temp.pl(lun, '2027-01-08 10:00'), 'pedido_por_vencer_fati/el lunes'),
  pg_temp.igual('con prórroga disponible', pg_temp.pl(mar, '2027-01-13 10:00'), 'pedido_en_gracia_fati/-') FROM p;
UPDATE orders SET notes = '{"customer_enable_24h_uses": 1}' FROM p WHERE id = p.mar;
SELECT pg_temp.igual('ya usó la prórroga', pg_temp.pl(mar, '2027-01-13 10:00'), 'pedido_en_gracia_final_fati/-') FROM p;

CREATE TEMP TABLE x AS SELECT v.* FROM (VALUES
  ('sin transporte cargado', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), NULL), 'pedido_por_vencer'),
  ('reservado', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), p_item => 'reserved'), 'pedido_por_vencer'),
  ('cargado por el equipo', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), p_source => 'admin'), '-'),
  ('cerrado', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), p_status => 'closed'), '-'),
  ('en espera', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), p_item => 'waiting'), 'pedido_por_vencer/tiene_productos_en_espera'),
  ('todo cancelado', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), p_item => 'cancelled'), 'pedido_por_vencer/sin_productos'),
  ('retira', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), 'Retira Local'), 'pedido_por_vencer/retira_en_local'),
  ('Resistencia', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), p_ciudad => 'Resistencia'), 'pedido_por_vencer/retira_en_local'),
  ('ya pidió cerrar', pg_temp.pedido(pg_temp.ar('2027-01-12 17:00'), p_notes => '{"customer_requested_close": true}'), 'pedido_por_vencer/ya_pidio_cerrar')) v(q, o, e);
SELECT pg_temp.igual(q, pg_temp.toca(o, '2027-01-11 10:00'), e) FROM x;
CREATE TEMP TABLE b AS SELECT pg_temp.pedido(pg_temp.ar('2027-01-12 17:00')) AS baja, pg_temp.pedido(pg_temp.ar('2027-01-12 17:00')) AS avisada;
INSERT INTO wa_bajas (phone_e164, origen) SELECT public.fn_wa_phone_e164(c.phone), 'boton' FROM b JOIN orders o ON o.id = b.baja JOIN customers c ON c.id = o.customer_id;
INSERT INTO admin_order_expiry_warn_sent (order_id, sent_at) SELECT avisada, pg_temp.ar('2027-01-10 18:00') FROM b;
SELECT pg_temp.igual('baja', pg_temp.toca(baja, '2027-01-11 10:00'), 'pedido_por_vencer/baja'),
       pg_temp.igual('avisada por el equipo', pg_temp.toca(avisada, '2027-01-11 10:00'), 'pedido_por_vencer/ya_le_escribio_el_equipo') FROM b;

-- ---------- 439: encolar y revisar ----------
DELETE FROM orders;
CREATE TEMP TABLE e AS SELECT
  pg_temp.pedido((date_trunc('day', now(), 'America/Argentina/Buenos_Aires') + interval '1 day 17 hours'), p_linea => 'ani') AS a,
  pg_temp.pedido((date_trunc('day', now(), 'America/Argentina/Buenos_Aires') + interval '1 day 17 hours'), p_nombre => '?raro') AS f;
CREATE TEMP TABLE h AS SELECT date_trunc('day', now(), 'America/Argentina/Buenos_Aires') + interval '10 hours' AS t;
-- Hoy tiene que contar como día hábil previo para que la prueba no dependa del día en que se corre.
CREATE OR REPLACE FUNCTION public.fn_is_business_day(p_date date) RETURNS boolean LANGUAGE sql STABLE AS 'select true';
DELETE FROM order_deadline_holidays;
SELECT pg_temp.igual('nace apagado', (SELECT public.rpc_wa_cron_enqueue_pedidos_web(t)::jsonb->>'motivo' FROM h), 'apagado');
UPDATE wa_pedidos_web_settings SET modo = 'prueba';
SELECT pg_temp.igual('prueba sin teléfonos no encola', (SELECT public.rpc_wa_cron_enqueue_pedidos_web(t)::jsonb->>'insertados' FROM h), '0');
UPDATE wa_pedidos_web_settings SET modo = 'live';
SELECT pg_temp.igual('encola dos', (SELECT public.rpc_wa_cron_enqueue_pedidos_web(t)::jsonb->>'insertados' FROM h), '2');
SELECT pg_temp.igual('repetir no duplica', (SELECT public.rpc_wa_cron_enqueue_pedidos_web(t)::jsonb->>'insertados' FROM h), '0');
SELECT pg_temp.igual('línea de Ani', (SELECT template_name FROM wa_outbox, e WHERE order_id = e.a), 'pedido_por_vencer_ani');
SELECT pg_temp.igual('sin línea va por Fati', (SELECT template_name || ' ' || left(preview_text, 32) FROM wa_outbox, e WHERE order_id = e.f), 'pedido_por_vencer_fati ¡Hola qué tal! Soy Fati de FyL 👋');
SELECT pg_temp.igual('variables de la plantilla', (SELECT string_agg(v->>'name' || '=' || (v->>'text'), ',') FROM wa_outbox, e, jsonb_array_elements(template_params) v WHERE order_id = e.a), 'nombre=Clienta,dia=mañana');
SELECT pg_temp.igual('ningún texto vacío', (SELECT count(*)::text FROM unnest(ARRAY['pedido_por_vencer_', 'pedido_en_gracia_', 'pedido_en_gracia_final_']) k, unnest(ARRAY['ani', 'fati']) l
  WHERE public.fn_wa_pedidos_web_texto(k || l, 'Ana', 'mañana') IS NULL
     OR public.fn_wa_pedidos_web_texto(k || l, 'Ana', 'mañana') LIKE '%{{%'), '0');
CREATE FUNCTION pg_temp.rev() RETURNS text LANGUAGE sql AS $$ SELECT coalesce(public.fn_wa_pedidos_web_revisar(w.id, w.created_at), 'enviar') FROM wa_outbox w, e WHERE w.order_id = e.a $$;
SELECT pg_temp.igual('revisar: enviar', pg_temp.rev(), 'enviar');
SELECT pg_temp.igual('revisar: demorado', (SELECT public.fn_wa_pedidos_web_revisar(w.id, w.created_at + interval '4 hours') FROM wa_outbox w, e WHERE w.order_id = e.a), 'demorado');
UPDATE orders SET notes = '{"customer_requested_close": true}' FROM e WHERE id = e.a;
SELECT pg_temp.igual('revisar: pidió cerrar', pg_temp.rev(), 'ya_pidio_cerrar');
UPDATE orders SET notes = NULL, dismantle_at = dismantle_at + interval '1 day' FROM e WHERE id = e.a;
SELECT pg_temp.igual('revisar: cambió el plazo', pg_temp.rev(), 'cambio_el_plazo');
UPDATE orders SET status = 'closed' FROM e WHERE id = e.a;
SELECT pg_temp.igual('revisar: cerrado', pg_temp.rev(), 'pedido_ya_resuelto');
UPDATE wa_pedidos_web_settings SET modo = 'off';
SELECT pg_temp.igual('revisar: apagado', pg_temp.rev(), 'apagado');

-- ---------- 439: lo que consulta el bot ----------
CREATE FUNCTION pg_temp.bot(p_ahora timestamptz DEFAULT now()) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT v.kind || '/' || v.order_status || '/' || v.sigue_reservado || '/' || v.puede_pedir_prorroga
    FROM wa_outbox w, e, public.fn_wa_aviso_pedido_vigente(w.to_phone_e164, p_ahora) v WHERE w.order_id = e.a), '-') $$;
SELECT pg_temp.igual('bot: todavía no enviado', pg_temp.bot(), '-');
UPDATE wa_outbox SET status = 'sent', sent_at = now();
UPDATE orders SET status = 'active', dismantle_at = now() + interval '1 hour' FROM e WHERE id = e.a;
SELECT pg_temp.igual('bot: antes del plazo no hay prórroga', pg_temp.bot(), 'pedido_por_vencer/active/true/false');
UPDATE orders SET dismantle_at = now() - interval '1 hour' FROM e WHERE id = e.a;
SELECT pg_temp.igual('bot: vencido puede pedir prórroga', pg_temp.bot(), 'pedido_por_vencer/active/true/true');
UPDATE orders SET notes = '{"customer_enable_24h_uses": 1}' FROM e WHERE id = e.a;
SELECT pg_temp.igual('bot: ya la usó', pg_temp.bot(), 'pedido_por_vencer/active/true/false');
UPDATE orders SET status = 'closed' FROM e WHERE id = e.a;
SELECT pg_temp.igual('bot: cerrado', pg_temp.bot(), 'pedido_por_vencer/closed/false/false');
UPDATE orders SET status = 'expired' FROM e WHERE id = e.a;
SELECT pg_temp.igual('bot: vencido sin desarmar', pg_temp.bot(), 'pedido_por_vencer/expired/true/false');
UPDATE orders SET status = 'cancelled' FROM e WHERE id = e.a;
SELECT pg_temp.igual('bot: cancelado', pg_temp.bot(), 'pedido_por_vencer/cancelled/false/false');
SELECT pg_temp.igual('bot: aviso viejo', pg_temp.bot(now() + interval '3 days'), '-');

-- ---------- permisos ----------
SELECT pg_temp.igual('permiso ' || r || ' ' || f, has_function_privilege(r, f, 'EXECUTE')::text, e) FROM (VALUES
  ('anon', 'public.rpc_admin_dismantle_order(uuid,text,text)', 'false'), ('authenticated', 'public.rpc_admin_dismantle_order(uuid,text,text)', 'true'),
  ('authenticated', 'public.fn_order_close_limit_at(uuid)', 'false'), ('authenticated', 'public.rpc_wa_cron_enqueue_pedidos_web(timestamptz)', 'false'),
  ('authenticated', 'public.fn_wa_pedidos_web_candidatas(timestamptz)', 'false'), ('anon', 'public.fn_wa_pedidos_web_revisar(uuid,timestamptz)', 'false'),
  ('authenticated', 'public.fn_wa_aviso_pedido_vigente(text,timestamptz)', 'false'), ('service_role', 'public.fn_wa_aviso_pedido_vigente(text,timestamptz)', 'true'),
  ('service_role', 'public.fn_wa_pedidos_web_revisar(uuid,timestamptz)', 'true')) v(r, f, e);
ROLLBACK;
