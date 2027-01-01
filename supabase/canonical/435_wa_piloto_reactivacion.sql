-- 435: piloto de recuperación de clientas, 5 al 7 de enero de 2027 (decisión del dueño, 24/12/2026).
-- Última compra hace 61 a 120 días al 5/1; la mitad, al azar, no recibe nada para comparar ventas.
--
-- NACE APAGADO: wa_reactivacion_settings.piloto_modo = 'off'. No envía nada hasta que el dueño apruebe la lista.
-- Es independiente del automático (modo) y de las consultas (consultas_modo). Requiere 429 a 434.
-- Rollback: 435_ROLLBACK_wa_piloto_reactivacion.sql
begin;

alter table public.wa_reactivacion_settings
  add column if not exists piloto_modo text not null default 'off' check (piloto_modo in ('off', 'live'));

create table if not exists public.wa_piloto_reactivacion (
  phone_e164    text primary key,
  customer_id   uuid not null,
  nombre        text not null,
  channel_owner text not null check (channel_owner in ('ani', 'fati')),
  ultima_compra timestamptz not null,
  dias_al_envio integer not null,
  grupo         text not null check (grupo in ('mensaje', 'control')),
  fecha_envio   date check ((grupo = 'mensaje') = (fecha_envio is not null)),
  created_at    timestamptz not null default now()
);
comment on table public.wa_piloto_reactivacion is
  'Lista congelada del piloto. Medir por grupo asignado, aunque a última hora alguna no haya recibido el mensaje.';
alter table public.wa_piloto_reactivacion enable row level security;
revoke all on public.wa_piloto_reactivacion from public, anon, authenticated;
grant select, insert, update, delete on public.wa_piloto_reactivacion to service_role;

-- Mismas exclusiones que el automático (429 y 433), con otra ventana de días. 55 a 122 cubre desde el armado de la
-- lista (30/12) hasta el último envío (7/1).
do $$
declare
  v_def text := pg_get_functiondef('public.fn_wa_reactivacion_candidatas()'::regprocedure);
  v_cambios text[][] := array[
    ['FUNCTION public.fn_wa_reactivacion_candidatas()', 'FUNCTION public.fn_wa_piloto_candidatas()'],
    ['(d.dias between cfg.dias_primero and cfg.dias_primero + cfg.ventana_dias', '(d.dias between 55 and 122'],
    ['or d.dias between cfg.dias_ultimo and cfg.dias_ultimo + cfg.ventana_dias)', ')']];
  i integer;
begin
  for i in 1 .. array_length(v_cambios, 1) loop
    if (length(v_def) - length(replace(v_def, v_cambios[i][1], ''))) <> length(v_cambios[i][1]) then
      raise exception '435: fn_wa_reactivacion_candidatas cambió; revisar a mano (cambio %)', i;
    end if;
    v_def := replace(v_def, v_cambios[i][1], v_cambios[i][2]);
  end loop;
  execute v_def;
end $$;

-- Arma la lista una sola vez. El azar se reparte dentro de cada línea y tramo de días para que los grupos sean parejos.
create or replace function public.fn_wa_piloto_armar(p_inicio date)
returns integer
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare v_n integer;
begin
  if exists (select 1 from public.wa_piloto_reactivacion) then
    raise exception 'El piloto ya tiene lista';
  end if;
  insert into public.wa_piloto_reactivacion
    (phone_e164, customer_id, nombre, channel_owner, ultima_compra, dias_al_envio, grupo, fecha_envio)
  with elegidas as (
    select c.*, p_inicio - (c.ultima_compra at time zone 'America/Argentina/Buenos_Aires')::date as dias_envio
    from public.fn_wa_piloto_candidatas() c where c.motivo_exclusion is null
  ), sorteadas as (
    select e.*, row_number() over (partition by e.channel_owner, e.dias_envio > 90 order by random()) as n
    from elegidas e where e.dias_envio between 61 and 120
  ), grupos as (
    select s.*, case when s.n % 2 = 1 then 'mensaje' else 'control' end as grupo from sorteadas s
  )
  select g.phone_e164, g.customer_id, g.nombre, g.channel_owner, g.ultima_compra, g.dias_envio, g.grupo,
         case when g.grupo = 'mensaje'
              then p_inicio + ((row_number() over (partition by g.grupo order by random()) - 1) % 3)::integer end
  from grupos g;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create or replace function public.rpc_wa_cron_enqueue_piloto()
returns json
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_cfg public.wa_reactivacion_settings%rowtype;
  v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_nov record;
  v_n   integer;
begin
  select * into v_cfg from public.wa_reactivacion_settings where id;
  if v_cfg.piloto_modo is distinct from 'live'
     or coalesce((select mode from public.wa_settings where id), 'off') = 'off' then
    return json_build_object('ok', true, 'insertadas', 0, 'motivo', 'apagado');
  end if;
  -- El texto dice que esta semana entraron modelos nuevos.
  select * into v_nov from public.fn_wa_novedades_semana();
  if v_nov.calzado < v_cfg.min_novedades or v_nov.ropa < v_cfg.min_novedades then
    return json_build_object('ok', true, 'insertadas', 0, 'motivo', 'sin_novedades');
  end if;

  insert into public.wa_outbox (kind, channel_owner, to_phone_e164, customer_name, template_name,
                                template_params, preview_text, status, dedupe_key)
  select 'reactivacion_piloto', p.channel_owner, p.phone_e164, p.nombre,
         case p.channel_owner when 'ani' then v_cfg.plantilla_ani else v_cfg.plantilla_fati end,
         jsonb_build_array(jsonb_build_object('name', 'nombre', 'text', p.nombre)),
         public.fn_wa_reactivacion_texto(p.channel_owner, p.nombre), 'queued', 'reactivacion_piloto:' || p.phone_e164
  from public.wa_piloto_reactivacion p
  join public.fn_wa_piloto_candidatas() c on c.phone_e164 = p.phone_e164 and c.motivo_exclusion is null
  join public.wa_channels ch on ch.owner_key = p.channel_owner and ch.status = 'connected'
  where p.grupo = 'mensaje' and p.fecha_envio = v_hoy
  on conflict (dedupe_key) where dedupe_key is not null do nothing;
  get diagnostics v_n = row_count;
  return json_build_object('ok', true, 'insertadas', v_n);
end;
$$;

do $$
declare
  v_def   text := pg_get_functiondef('public.fn_wa_reactivacion_revisar(uuid)'::regprocedure);
  v_viejo text := 'then v_cfg.consultas_modo else v_cfg.modo end)';
  v_nuevo text := 'then v_cfg.consultas_modo when v_row.kind = ''reactivacion_piloto'' then v_cfg.piloto_modo else v_cfg.modo end)';
begin
  if position(v_nuevo in v_def) > 0 then
    return;
  end if;
  if (length(v_def) - length(replace(v_def, v_viejo, ''))) <> length(v_viejo) then
    raise exception '435: fn_wa_reactivacion_revisar cambió; revisar a mano';
  end if;
  execute replace(v_def, v_viejo, v_nuevo);
end $$;

do $$
declare f text;
begin
  foreach f in array array['fn_wa_piloto_candidatas()', 'fn_wa_piloto_armar(date)', 'rpc_wa_cron_enqueue_piloto()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- 9:50 del 5 al 7 de enero (12:50 UTC). Salen desde las 10:00, 20 por tanda.
select cron.schedule('wa-piloto-enqueue', '50 12 5-7 1 *', $cron$SELECT public.rpc_wa_cron_enqueue_piloto();$cron$);

commit;
