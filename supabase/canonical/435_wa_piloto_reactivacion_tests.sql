-- SOLO base de prueba, con 429 a 435 aplicadas. Todo termina en ROLLBACK.
begin;
create function pg_temp.espera(n text, ok boolean) returns text language sql as
$$ select case when ok then 'OK    ' else 'ERROR ' end || n $$;
update public.wa_settings set mode = 'live';
create temp table c as select n, gen_random_uuid() id, '+54937944' || lpad(n::text, 5, '0') tel, 55 + n as dias from generate_series(1, 70) n;
insert into public.customers (id, full_name, phone, city, kanban_inbox_owner)
select id, 'GOMEZ LAURA', tel, 'Goya', case when n % 3 = 0 then 'ani' else 'fati' end from c;
insert into public.orders (customer_id, status, sent_at, created_at)
select id, 'sent', now() - make_interval(days => dias), now() - make_interval(days => dias) from c;
insert into public.wa_bajas (phone_e164, origen) select tel, 'manual' from c where n = 20;
create temp table hoy as select (now() at time zone 'America/Argentina/Buenos_Aires')::date d;
select public.fn_wa_piloto_armar(d) > 0 from hoy;
create temp view p as select * from public.wa_piloto_reactivacion where phone_e164 like '+54937944%';
select pg_temp.espera('solo 61 a 120 días', (select min(dias_al_envio) >= 61 and max(dias_al_envio) <= 120 and count(*) = 59 from p));
select pg_temp.espera('la baja no entra', not exists (select 1 from p join c on c.tel = p.phone_e164 where c.n = 20));
select pg_temp.espera('mitad y mitad', (select abs(count(*) filter (where grupo = 'mensaje') - count(*) filter (where grupo = 'control')) <= 4 from p));
select pg_temp.espera('el control no tiene fecha', not exists (select 1 from p where grupo = 'control' and fecha_envio is not null));
select pg_temp.espera('apagado no encola', public.rpc_wa_cron_enqueue_piloto()->>'motivo' = 'apagado');
update public.wa_reactivacion_settings set piloto_modo = 'live', modo = 'off';
insert into public.products (id, handle, name, category, status, last_published_at)
select gen_random_uuid(), 'r' || n, 'Prod435 ' || n, case when n <= 2 then 'Calzado' else 'Ropa' end, 'active', now() - interval '1 day' from generate_series(1, 4) n;
insert into public.publication_events (product_id, published_at) select id, now() - interval '1 day' from public.products where name like 'Prod435 %';
-- Una compró después de armada la lista.
create temp table compro as select phone_e164, customer_id from p, hoy where fecha_envio = d limit 1;
insert into public.orders (customer_id, status) select customer_id, 'active' from compro;
select public.rpc_wa_cron_enqueue_piloto();
create temp view o as select * from public.wa_outbox where kind = 'reactivacion_piloto' and to_phone_e164 like '+54937944%';
select pg_temp.espera('encola solo las de hoy, menos la que compró',
  (select count(*) from o) = (select count(*) - 1 from p, hoy where fecha_envio = d) and (select count(*) from o) > 0);
select pg_temp.espera('nadie del control', not exists (select 1 from o join p on p.phone_e164 = o.to_phone_e164 where p.grupo = 'control'));
select pg_temp.espera('plantilla según línea y con nombre', not exists (select 1 from o where template_name <> 'recuperacion_' || channel_owner or template_params->0->>'text' <> 'Laura'));
select pg_temp.espera('pasa la revisión con el automático apagado', not exists (select 1 from o where public.fn_wa_reactivacion_revisar(id) is not null));
select pg_temp.espera('repetir no duplica', (public.rpc_wa_cron_enqueue_piloto()->>'insertadas')::int = 0);
update public.wa_reactivacion_settings set piloto_modo = 'off', modo = 'live';
select pg_temp.espera('su interruptor lo frena', not exists (select 1 from o where public.fn_wa_reactivacion_revisar(id) is distinct from 'apagado'));
rollback;
