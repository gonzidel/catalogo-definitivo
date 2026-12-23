-- 429: bajas de WhatsApp + mensaje automático a clientas que dejaron de comprar.
--
-- NACE APAGADO: wa_reactivacion_settings.modo = 'off'. Aplicar esta migración no envía nada.
-- Lo único que empieza a funcionar al aplicarla es el registro de bajas.
-- No aplicar en producción sin aprobación explícita del SQL exacto.
--
-- Orden de activación: 1) desplegar wa-dispatch de este mismo cambio, 2) aplicar 429, 3) prueba con
-- un número propio, 4) modo 'live'. El wa-dispatch anterior no sabe mandar la variable {{nombre}}
-- ni revisa las bajas.
--
-- Requiere (ya presentes en fyl-core): wa_outbox con dedupe_key, wa_channels, wa_webhook_events,
-- fn_wa_phone_e164, rpc_wa_ai_pending_turns, rpc_wa_cron_enqueue_expiry_events,
-- rpc_get_nuevos_ingresos_products, wa_ai_settings.
-- Rollback: 429_ROLLBACK_wa_reactivacion_y_bajas.sql

begin;

do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'wa_outbox' and column_name = 'dedupe_key') then
    raise exception '429: falta wa_outbox.dedupe_key; la base no es la esperada';
  end if;
  if to_regprocedure('public.rpc_wa_ai_pending_turns(timestamptz,integer,integer)') is null then
    raise exception '429: falta rpc_wa_ai_pending_turns; la base no es la esperada';
  end if;
end $$;

-- ───────────────────────── 1. Bajas ─────────────────────────

create table if not exists public.wa_bajas (
  phone_e164  text primary key,
  activa      boolean not null default true,
  origen      text not null check (origen in ('boton', 'texto', 'preferencias_whatsapp', 'ycloud', 'manual')),
  event_id    text,
  nota        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.wa_bajas is
  'Teléfonos que pidieron no recibir promociones por WhatsApp. Vale para las dos líneas. No frena avisos de pedidos. activa=false: volvió a aceptar.';

alter table public.wa_bajas enable row level security;
drop policy if exists wa_bajas_admin_all on public.wa_bajas;
create policy wa_bajas_admin_all on public.wa_bajas for all to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));
revoke all on public.wa_bajas from public, anon;
grant select, insert, update, delete on public.wa_bajas to authenticated, service_role;

-- Decide si un texto es un pedido de baja. Compara el mensaje ENTERO: "dar de baja el pedido" no cuenta.
create or replace function public.fn_wa_es_pedido_de_baja(p_texto text)
returns boolean
language sql
immutable
set search_path = public, pg_catalog
as $$
  select btrim(regexp_replace(
           translate(lower(coalesce(p_texto, '')), 'áéíóúü', 'aeiouu'), '[^a-zñ]+', ' ', 'g'))
         in ('baja', 'stop', 'darme de baja', 'dame de baja', 'denme de baja', 'quiero darme de baja',
             'no recibir mas', 'no quiero recibir mas', 'no quiero recibir mas mensajes',
             'no quiero mas mensajes', 'no me manden mas mensajes', 'no me mandes mas mensajes',
             'no me envien mas mensajes');
$$;

create or replace function public.fn_wa_registrar_baja()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_msg    jsonb := new.payload->'whatsappInboundMessage';
  v_phone  text;
  v_origen text;
  v_activa boolean := true;
begin
  if new.type = 'whatsapp.inbound_message.received' then
    v_phone := v_msg->>'from';
    if v_msg->>'type' = 'button'
       and (public.fn_wa_es_pedido_de_baja(v_msg->'button'->>'text')
            or public.fn_wa_es_pedido_de_baja(v_msg->'button'->>'payload')) then
      v_origen := 'boton';
    elsif v_msg->>'type' = 'interactive'
       and public.fn_wa_es_pedido_de_baja(v_msg->'interactive'->'button_reply'->>'title') then
      v_origen := 'boton';
    elsif v_msg->>'type' = 'text' and public.fn_wa_es_pedido_de_baja(v_msg->'text'->>'body') then
      v_origen := 'texto';
    end if;
  elsif new.type = 'whatsapp.user.preferences'
     and new.payload->'whatsappUserPreference'->>'category' = 'marketing_messages' then
    v_phone  := new.payload->'whatsappUserPreference'->>'contactPhoneNumber';
    v_origen := 'preferencias_whatsapp';
    v_activa := (new.payload->'whatsappUserPreference'->>'value') is distinct from 'resume';
  elsif new.type = 'contact.unsubscribe.created' then
    v_phone  := new.payload->'unsubscriberChanged'->>'phoneNumber';
    v_origen := 'ycloud';
  end if;

  if v_origen is null then
    return null;
  end if;

  v_phone := coalesce(public.fn_wa_phone_e164(v_phone), nullif(btrim(v_phone), ''));
  if v_phone is null then
    return null;
  end if;

  if v_activa then
    insert into public.wa_bajas (phone_e164, origen, event_id)
    values (v_phone, v_origen, new.event_id)
    on conflict (phone_e164) do update
      set activa = true, origen = excluded.origen, event_id = excluded.event_id, updated_at = now();
  else
    update public.wa_bajas
       set activa = false, event_id = new.event_id, updated_at = now()
     where phone_e164 = v_phone;
  end if;
  return null;
exception when others then
  -- Nunca voltear el INSERT del webhook: se perdería el mensaje entrante entero.
  raise warning 'fn_wa_registrar_baja: evento % sin procesar: %', new.event_id, sqlerrm;
  return null;
end;
$$;

drop trigger if exists trg_wa_registrar_baja on public.wa_webhook_events;
create trigger trg_wa_registrar_baja
  after insert on public.wa_webhook_events
  for each row
  when (new.type in ('whatsapp.inbound_message.received', 'whatsapp.user.preferences', 'contact.unsubscribe.created'))
  execute function public.fn_wa_registrar_baja();

-- ───────────────────────── 2. Configuración ─────────────────────────

create table if not exists public.wa_reactivacion_settings (
  id                 boolean primary key default true check (id),
  modo               text not null default 'off' check (modo in ('off', 'live')),
  dias_primero       integer not null default 45 check (dias_primero > 0),
  dias_ultimo        integer not null default 105,
  ventana_dias       integer not null default 14 check (ventana_dias between 0 and 30),
  dias_sin_charla    integer not null default 15 check (dias_sin_charla between 0 and 90),
  dias_entre_promos  integer not null default 30 check (dias_entre_promos >= 0),
  dias_sin_respuesta integer not null default 60 check (dias_sin_respuesta >= 0),
  tope_diario        integer not null default 25 check (tope_diario >= 0),
  min_novedades      integer not null default 2 check (min_novedades >= 1),
  retener_bot_dias   integer not null default 7 check (retener_bot_dias >= 0),
  plantilla_fati     text not null default 'recuperacion_fati',
  plantilla_ani      text not null default 'recuperacion_ani',
  telefonos_prueba   text[] not null default '{}',
  updated_at         timestamptz not null default now(),
  check (dias_ultimo > dias_primero + ventana_dias)
);
insert into public.wa_reactivacion_settings (id) values (true) on conflict (id) do nothing;

comment on table public.wa_reactivacion_settings is
  'Automático de clientas que dejaron de comprar. Decisión del dueño (23/12/2026): primer mensaje a los 45 días, último a los 105. modo=off lo apaga.';
comment on column public.wa_reactivacion_settings.ventana_dias is
  'Días de espera después de los 45/105 si justo no hubo novedades, era feriado o estaba en una charla. Pasada la ventana no se le escribe.';

alter table public.wa_reactivacion_settings enable row level security;
drop policy if exists wa_reactivacion_settings_admin_all on public.wa_reactivacion_settings;
create policy wa_reactivacion_settings_admin_all on public.wa_reactivacion_settings for all to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));
revoke all on public.wa_reactivacion_settings from public, anon;
grant select, update on public.wa_reactivacion_settings to authenticated;
grant select, insert, update, delete on public.wa_reactivacion_settings to service_role;

-- ───────────────────────── 3. Nombre de pila ─────────────────────────
-- customers.full_name mezcla "Gomez Maria" y "Maria Gomez": tomar la primera palabra saludaría por el apellido.
-- prioridad 2 = palabras que también son apellido; se usan solo si no hay otro nombre.

create table if not exists public.wa_nombres_pila (
  nombre    text primary key,
  prioridad smallint not null default 1 check (prioridad in (1, 2))
);
alter table public.wa_nombres_pila enable row level security;
revoke all on public.wa_nombres_pila from public, anon, authenticated;
grant select, insert, update, delete on public.wa_nombres_pila to service_role;

insert into public.wa_nombres_pila (nombre)
select distinct n from unnest(string_to_array(
  'abigail abril adela adriana adrian agostina agustina agustin aidee ailen aylen alba albertina aldana alejandra alejandro '
  'alexandra alexis alicia alma alina amalia amanda ambar amelia amparo ana anabel anabela anabella anahi analia andrea andres angela '
  'angeles angelica anita antonela antonella antonia antonio araceli ariadna ariana ariel armando aurora ayelen '
  'azucena barbara beatriz belen berta betiana betina bianca bibiana blanca brenda brisa bruno camila candela carina '
  'carla carlos carmen carolina catalina cecilia celeste celia celina cesar cinthia cintia clara claribel clarisa '
  'claudia claudio constanza coral corina cristian cristina cynthia dahiana daiana dalila dalma damaris daniel daniela dana dario '
  'david debora deborah delfina delia denis denise diana diego dina dolores dominga dora edith eduardo elba elda elena eliana elias elida '
  'elina elisa elisabet elisabeth elizabet elizabeth eloisa elsa elvira emanuel emilce emilia emma encarnacion enrique erica erika ernesto '
  'esmeralda estefani estefania estela ester esteban esther eugenia eva evangelina evelin eveling evelyn ezequiel '
  'fabian fabiana fabiola facundo fatima federico felicitas felipe felisa fernanda fernando fiama fiorella flavia flavio flor florencia florentina '
  'francisca francisco gabriel gabriela georgina geraldine gilda gimena gisel gisela gisella giselle giuliana gladis '
  'gladys gloria graciela gregoria grisel griselda guadalupe guillermina guillermo gustavo haydee hector hilda horacio hugo ignacio iliana ines '
  'ingrid irene irina iris irma isabel isabella itati ivan ivana ivon ivonne jacqueline jaquelina jaqueline javier jazmin '
  'jenifer jennifer jesica jessica jimena joana joaquin johana johanna jonathan jorge jorgelina jose josefa josefina juan juana '
  'judit judith julia julian juliana julieta julio karen karina karla katherine lara laura laureana leandro leila leonardo leonela leonor '
  'leticia letizia lidia liliana lilian lina lisandro lorena lorenza lourdes luana lucas lucia luciana luciano lucila lucrecia ludmila '
  'luis luisa luz mabel macarena magali magdalena maia maira malena malvina manuel manuela mara marcela marcelo marcos margarita '
  'maria mariana marianela mariano maribel maricel mariel mariela marilin marilina marilyn marina mario marisa marisel marisol '
  'marlene marta martha martina matias matilde mauricio mauro maximiliano maximo mayra melanie melina melisa melissa mercedes mia micaela miguel '
  'milagro milagros milena mireya miriam mirian mirna mirta mirtha monica nadia nahiara nahir nair nancy nanci natacha natali '
  'natalia nayla nelida nelly nestor nicolas nicole nidia nieves nilda noelia noemi nora norma olga oriana oscar pablo '
  'pamela paola patricia patricio paula paulina pedro perla pilar priscila rafael rafaela ramona raquel raul rebeca regina ricardo '
  'rita roberto rocio rodolfo romina roque rosa rosalia rosana rosario roxana ruben ruth sabina sabrina salome samanta samira sandra '
  'santiago sara sebastian selena selene selva sergio sheila silvana silvia silvina sofia solange soledad sonia soraya '
  'stefania stella susana tamara tania tatiana teresa teresita tiziana tomas tomasa trinidad valentina valeria vanesa vanessa vanina '
  'veronica victor victoria vilma virginia viviana walter wanda ximena yael yamila yanet yanina yasmin yesica yessica yisela yoana '
  'yohana yolanda yuliana zaira zoe zulema zulma zunilda', ' ')) n
where n <> ''
on conflict (nombre) do nothing;

insert into public.wa_nombres_pila (nombre, prioridad)
select n, 2 from unnest(string_to_array(
  'alfonso alonso argentina benito franco gil jaime leon lucero lujan luna martin miranda paz ramon rodrigo roman sol valentin', ' ')) n
on conflict (nombre) do nothing;

create or replace function public.fn_wa_nombre_pila(p_full_name text)
returns text
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select initcap(lower(t.palabra))
  from regexp_split_to_table(coalesce(p_full_name, ''), '[^[:alpha:]]+') with ordinality as t(palabra, pos)
  join public.wa_nombres_pila n on n.nombre = translate(lower(t.palabra), 'áéíóúü', 'aeiouu')
  order by n.prioridad, t.pos
  limit 1;
$$;

-- ───────────────────────── 4. Cola: tipos nuevos ─────────────────────────

alter table public.wa_outbox drop constraint if exists wa_outbox_kind_check;
alter table public.wa_outbox add constraint wa_outbox_kind_check check (kind in (
  'order_deadline_reached', 'order_expired',
  'meli_publish_error', 'meli_sync_error', 'meli_oversold', 'meli_onboard_issue',
  'reactivacion_primero', 'reactivacion_ultimo', 'reactivacion_piloto', 'reactivacion_prueba'));

alter table public.wa_outbox drop constraint if exists wa_outbox_order_kinds_need_order;
alter table public.wa_outbox add constraint wa_outbox_order_kinds_need_order check (
  kind like 'meli\_%' or kind like 'reactivacion\_%' or (order_id is not null and dismantle_at is not null));

create index if not exists idx_wa_outbox_reactivacion_phone
  on public.wa_outbox (to_phone_e164, created_at desc) where kind like 'reactivacion\_%';

-- El tope diario de avisos de pedidos contaba TODA la cola: sin esto, una tanda de promociones dejaría
-- pedidos sin aviso de vencimiento. Se cambia solo esa línea; si el texto no es el esperado, aborta.
do $$
declare
  v_def   text := pg_get_functiondef('public.rpc_wa_cron_enqueue_expiry_events()'::regprocedure);
  v_viejo text := 'WHERE created_at >= date_trunc(''day'', now());';
  v_nuevo text := 'WHERE created_at >= date_trunc(''day'', now()) AND kind NOT LIKE ''reactivacion\_%'';';
begin
  if position(v_nuevo in v_def) > 0 then
    return;
  end if;
  if (length(v_def) - length(replace(v_def, v_viejo, ''))) <> length(v_viejo) then
    raise exception '429: rpc_wa_cron_enqueue_expiry_events cambió; revisar el tope diario a mano';
  end if;
  execute replace(v_def, v_viejo, v_nuevo);
end $$;

-- ───────────────────────── 5. Quiénes ─────────────────────────

create or replace function public.fn_wa_novedades_semana()
returns table (calzado integer, ropa integer)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select count(distinct p.name) filter (where p.category = 'Calzado')::integer,
         count(distinct p.name) filter (where p.category = 'Ropa')::integer
  from public.rpc_get_nuevos_ingresos_products(7) n
  join public.products p on p.name = n.product_name and p.status = 'active';
$$;

-- Todas las que hoy están en la ventana de los 45 o los 105 días. motivo_exclusion null = le corresponde mensaje.
-- Se agrupa por teléfono: hay clientas con más de una ficha y con compras de mostrador sin vincular.
create or replace function public.fn_wa_reactivacion_candidatas()
returns table (
  customer_id uuid, phone_e164 text, nombre text, channel_owner text, kind text,
  ultima_compra timestamptz, dias integer, motivo_exclusion text
)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  with cfg as materialized (
    select s.*, (now() at time zone 'America/Argentina/Buenos_Aires')::date as hoy
    from public.wa_reactivacion_settings s where s.id
  ),
  fichas as materialized (
    select c.id, public.fn_wa_phone_e164(c.phone) as phone, c.full_name, c.kanban_inbox_owner,
           c.whatsapp_invalid_at, c.public_sales_customer_id
    from public.customers c
    where public.fn_wa_phone_e164(c.phone) is not null
  ),
  compras as (
    select f.phone, f.id as customer_id, coalesce(o.sent_at, o.closed_at, o.created_at) as fecha
    from public.orders o join fichas f on f.id = o.customer_id
    where o.status in ('sent', 'closed')
    union all
    select f.phone, f.id, s.created_at
    from public.public_sales s join fichas f on f.public_sales_customer_id = s.customer_id
    where s.voided_at is null
    union all
    select public.fn_wa_phone_e164(pc.phone), null, s.created_at
    from public.public_sales s join public.public_sales_customers pc on pc.id = s.customer_id
    where s.voided_at is null and public.fn_wa_phone_e164(pc.phone) is not null
  ),
  ultima as (
    select c.phone, max(c.fecha) as fecha,
           (array_agg(c.customer_id order by c.fecha desc) filter (where c.customer_id is not null))[1] as customer_id
    from compras c group by c.phone
  ),
  en_ventana as materialized (
    select u.phone, u.customer_id, u.fecha, d.dias,
           case when d.dias < cfg.dias_ultimo then 'reactivacion_primero' else 'reactivacion_ultimo' end as kind
    from ultima u cross join cfg
    cross join lateral (
      select cfg.hoy - (u.fecha at time zone 'America/Argentina/Buenos_Aires')::date as dias) d
    where u.customer_id is not null
      and (d.dias between cfg.dias_primero and cfg.dias_primero + cfg.ventana_dias
           or d.dias between cfg.dias_ultimo and cfg.dias_ultimo + cfg.ventana_dias)
  ),
  charlas as materialized (
    select public.fn_wa_phone_e164(e.payload->'whatsappInboundMessage'->>'from') as phone,
           e.payload->'whatsappInboundMessage'->>'to' as linea, e.received_at, true as es_entrada
    from public.wa_webhook_events e
    where e.type = 'whatsapp.inbound_message.received' and e.received_at >= now() - interval '120 days'
      and e.payload->'whatsappInboundMessage'->>'type' is distinct from 'system'
    union all
    select public.fn_wa_phone_e164(e.payload->'whatsappMessage'->>'to'),
           e.payload->'whatsappMessage'->>'from', e.received_at, false
    from public.wa_webhook_events e
    where e.type = 'whatsapp.smb.message.echoes' and e.received_at >= now() - interval '120 days'
  ),
  ultima_charla as (
    select distinct on (c.phone) c.phone, c.received_at, ch.owner_key
    from charlas c
    left join public.wa_channels ch on ch.phone_e164 = c.linea
    where c.phone in (select v.phone from en_ventana v)
    order by c.phone, c.received_at desc
  ),
  ultima_entrada as (
    select c.phone, max(c.received_at) as entrada_at
    from charlas c
    where c.es_entrada and c.phone in (select v.phone from en_ventana v)
    group by c.phone
  ),
  armada as (
    select v.*, ue.entrada_at, f.full_name, public.fn_wa_nombre_pila(f.full_name) as nombre,
           coalesce(uc.owner_key, f.kanban_inbox_owner) as linea, uc.received_at as charla_at
    from en_ventana v
    join fichas f on f.id = v.customer_id
    left join ultima_charla uc on uc.phone = v.phone
    left join ultima_entrada ue on ue.phone = v.phone
  )
  select a.customer_id, a.phone, a.nombre, a.linea, a.kind, a.fecha, a.dias,
    case
      when exists (select 1 from public.wa_bajas b where b.phone_e164 = a.phone and b.activa) then 'baja'
      when exists (select 1 from fichas f where f.phone = a.phone and f.whatsapp_invalid_at is not null)
        then 'whatsapp_invalido'
      when exists (select 1 from public.orders o join fichas f on f.id = o.customer_id
                   where f.phone = a.phone
                     and o.status not in ('sent', 'closed', 'cancelled', 'expired', 'devolución'))
        then 'pedido_abierto'
      when exists (select 1 from public.orders o join fichas f on f.id = o.customer_id
                   where f.phone = a.phone and o.status = 'devolución'
                     and o.updated_at >= now() - make_interval(days => cfg.dias_primero))
        then 'devolucion_reciente'
      when a.charla_at >= now() - make_interval(days => cfg.dias_sin_charla) then 'charla_reciente'
      -- Ya recibió este mismo mensaje después de su última compra.
      when exists (select 1 from public.wa_outbox w
                   where w.to_phone_e164 = a.phone and w.kind = a.kind and w.status <> 'skipped'
                     and w.created_at > a.fecha) then 'ya_enviado'
      when exists (select 1 from public.wa_outbox w
                   where w.to_phone_e164 = a.phone and w.kind like 'reactivacion\_%'
                     and w.kind <> 'reactivacion_prueba' and w.status not in ('skipped', 'failed')
                     and (w.created_at >= now() - make_interval(days => cfg.dias_entre_promos)
                          -- La espera larga es solo si no contestó esa promoción.
                          or (w.created_at > a.fecha
                              and (a.entrada_at is null or a.entrada_at < w.created_at)
                              and w.created_at >= now() - make_interval(days => cfg.dias_sin_respuesta))))
        then 'promo_reciente'
      when a.linea is null or a.linea not in ('ani', 'fati') then 'sin_linea'
      when a.nombre is null then 'sin_nombre_claro'
    end
  from armada a cross join cfg;
$$;

comment on function public.fn_wa_reactivacion_candidatas() is
  'Solo lectura: a quién le tocaría hoy y por qué se excluye al resto. Se puede mirar con el automático apagado.';

-- ───────────────────────── 6. Encolar ─────────────────────────

create or replace function public.fn_wa_reactivacion_texto(p_owner text, p_nombre text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case when p_owner = 'ani' then
    'Hola ' || p_nombre || ', soy Ani de FyL 😊' || E'\n\n'
    || 'Le escribo porque esta semana entraron modelos nuevos de calzado y ropa.' || E'\n\n'
    || 'Si le gusta alguno, páseme por acá nomás el artículo y el talle y le confirmo si queda. También puede pedirlo en la web, como le resulte más cómodo.'
  else
    'Hola ' || p_nombre || ', soy Fati de FyL 🙌🏻' || E'\n\n'
    || 'Te escribo porque esta semana entraron modelos nuevos de calzado y ropa.' || E'\n\n'
    || 'Si te gusta alguno, pasame por acá el artículo y el talle y te confirmo si queda. También podés pedirlo en la web, como te quede más cómodo.'
  end;
$$;

create or replace function public.rpc_wa_cron_enqueue_reactivacion()
returns json
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_cfg   public.wa_reactivacion_settings%rowtype;
  v_hoy   date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_nov   record;
  v_cupo  integer;
  v_n     integer := 0;
  v_row   record;
begin
  select * into v_cfg from public.wa_reactivacion_settings where id;
  if v_cfg.modo is distinct from 'live' then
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

  select * into v_nov from public.fn_wa_novedades_semana();
  if v_nov.calzado < v_cfg.min_novedades or v_nov.ropa < v_cfg.min_novedades then
    return json_build_object('ok', true, 'insertadas', 0, 'motivo', 'sin_novedades',
                             'calzado', v_nov.calzado, 'ropa', v_nov.ropa);
  end if;

  select greatest(0, v_cfg.tope_diario - count(*)) into v_cupo
  from public.wa_outbox
  where kind in ('reactivacion_primero', 'reactivacion_ultimo') and status <> 'skipped'
    and (created_at at time zone 'America/Argentina/Buenos_Aires')::date = v_hoy;

  -- Primero las que están por salir de la ventana.
  for v_row in
    select c.* from public.fn_wa_reactivacion_candidatas() c
    where c.motivo_exclusion is null
      and exists (select 1 from public.wa_channels ch
                  where ch.owner_key = c.channel_owner and ch.status = 'connected' and ch.phone_e164 is not null)
    order by c.dias - case c.kind when 'reactivacion_ultimo' then v_cfg.dias_ultimo else v_cfg.dias_primero end desc,
             c.phone_e164
    limit v_cupo
  loop
    insert into public.wa_outbox (kind, channel_owner, to_phone_e164, customer_name, template_name,
                                  template_params, preview_text, status, dedupe_key)
    values (v_row.kind, v_row.channel_owner, v_row.phone_e164, v_row.nombre,
            case v_row.channel_owner when 'ani' then v_cfg.plantilla_ani else v_cfg.plantilla_fati end,
            jsonb_build_array(jsonb_build_object('name', 'nombre', 'text', v_row.nombre)),
            public.fn_wa_reactivacion_texto(v_row.channel_owner, v_row.nombre), 'queued',
            v_row.kind || ':' || v_row.phone_e164 || ':'
              || (v_row.ultima_compra at time zone 'America/Argentina/Buenos_Aires')::date)
    on conflict (dedupe_key) where dedupe_key is not null do nothing;
    if found then
      v_n := v_n + 1;
    end if;
  end loop;

  return json_build_object('ok', true, 'insertadas', v_n);
end;
$$;

-- Última revisión, la llama wa-dispatch justo antes de enviar. null = se puede mandar.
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
  if exists (select 1 from public.wa_bajas b where b.phone_e164 = v_row.to_phone_e164 and b.activa) then
    return 'baja';
  end if;
  if coalesce((select mode from public.wa_settings where id), 'off') = 'off' then
    return 'wa_settings_off';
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

-- Prueba: encola la plantilla a un número de telefonos_prueba, aunque el automático esté apagado.
create or replace function public.rpc_wa_reactivacion_prueba(p_phone text, p_owner text, p_nombre text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_cfg   public.wa_reactivacion_settings%rowtype;
  v_phone text := public.fn_wa_phone_e164(p_phone);
  v_id    uuid;
begin
  select * into v_cfg from public.wa_reactivacion_settings where id;
  if v_phone is null or not exists (select 1 from unnest(v_cfg.telefonos_prueba) t
                                    where public.fn_wa_phone_e164(t) = v_phone) then
    raise exception 'El número no está en telefonos_prueba';
  end if;
  if p_owner not in ('ani', 'fati') or p_owner is null or coalesce(btrim(p_nombre), '') = '' then
    raise exception 'Línea o nombre inválido';
  end if;
  insert into public.wa_outbox (kind, channel_owner, to_phone_e164, customer_name, template_name,
                                template_params, preview_text, status)
  values ('reactivacion_prueba', p_owner, v_phone, p_nombre,
          case p_owner when 'ani' then v_cfg.plantilla_ani else v_cfg.plantilla_fati end,
          jsonb_build_array(jsonb_build_object('name', 'nombre', 'text', p_nombre)),
          public.fn_wa_reactivacion_texto(p_owner, p_nombre), 'queued')
  returning id into v_id;
  return v_id;
end;
$$;

-- ───────────────────────── 7. El bot no contesta en esos chats ─────────────────────────
-- Igual a la versión en producción (23/12/2026) más el NOT EXISTS final.

create or replace function public.rpc_wa_ai_pending_turns(
  p_since timestamptz, p_debounce_seconds integer default 45, p_limit integer default 25)
returns table (customer_phone text, line_phone text, last_event_id text, last_wamid text,
               last_received_at timestamptz, last_type text, proposal_id uuid, attempts integer)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  WITH inb AS (
    SELECT e.event_id,
           e.received_at,
           e.payload->'whatsappInboundMessage'->>'from'  AS cust,
           e.payload->'whatsappInboundMessage'->>'to'    AS line,
           e.payload->'whatsappInboundMessage'->>'wamid' AS wamid,
           e.payload->'whatsappInboundMessage'->>'type'  AS mtype
    FROM public.wa_webhook_events e
    WHERE e.type = 'whatsapp.inbound_message.received'
      AND e.received_at >= p_since
  ),
  last_inb AS (
    SELECT DISTINCT ON (cust) *
    FROM inb
    WHERE cust IS NOT NULL
    ORDER BY cust, received_at DESC
  )
  SELECT li.cust, li.line, li.event_id, li.wamid, li.received_at, li.mtype, p.id, coalesce(p.attempts, 0)
  FROM last_inb li
  LEFT JOIN public.wa_ai_proposals p ON p.trigger_event_id = li.event_id
  WHERE li.received_at <= now() - make_interval(secs => p_debounce_seconds)
    AND (p.id IS NULL
         OR (p.status = 'error' AND p.attempts < 3 AND p.updated_at < now() - interval '2 minutes'))
    -- 429: si le escribimos firmando Fati o Ani, contesta la persona y no el bot.
    AND NOT EXISTS (
      SELECT 1
      FROM public.wa_outbox w
      WHERE w.to_phone_e164 = public.fn_wa_phone_e164(li.cust)
        AND w.kind LIKE 'reactivacion\_%'
        AND w.status IN ('sending', 'sent', 'delivered', 'read')
        AND w.created_at <= li.received_at
        AND w.created_at >= li.received_at - make_interval(days => coalesce(
              (SELECT s.retener_bot_dias FROM public.wa_reactivacion_settings s WHERE s.id), 7)))
  ORDER BY li.received_at
  LIMIT greatest(1, least(p_limit, 100));
$$;

-- ───────────────────────── 8. Permisos y horario ─────────────────────────

do $$
declare f text;
begin
  foreach f in array array[
    'fn_wa_es_pedido_de_baja(text)', 'fn_wa_registrar_baja()', 'fn_wa_nombre_pila(text)',
    'fn_wa_novedades_semana()', 'fn_wa_reactivacion_candidatas()', 'fn_wa_reactivacion_texto(text,text)',
    'rpc_wa_cron_enqueue_reactivacion()', 'fn_wa_reactivacion_revisar(uuid)',
    'rpc_wa_reactivacion_prueba(text,text,text)', 'rpc_wa_ai_pending_turns(timestamptz,integer,integer)']
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- 9:05 de lunes a viernes (12:05 UTC). El envío lo hace wa-notifications-dispatch, que ya corre cada 15 minutos.
select cron.schedule('wa-reactivacion-enqueue', '5 12 * * 1-5',
                     $cron$SELECT public.rpc_wa_cron_enqueue_reactivacion();$cron$);

commit;
