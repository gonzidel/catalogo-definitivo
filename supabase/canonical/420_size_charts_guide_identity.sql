-- 420: Identidad de guías ML (table_content_hash / guide_content_hash / ml_revision).
-- ADITIVO. No modifica variant_sizes, stock, SKU, QR, carritos, pedidos ni publicaciones ML existentes
-- (solo agrega columnas nullable y clasifica guías históricas).
-- NO APLICAR EN PRODUCCIÓN sin autorización explícita + verificación previa (verify_talles_meli_readonly.sql).
-- algorithm_id alineado con supabase/functions/_shared/size-engine.js: mapFootToSizes@v1
--
-- Transacción: este script NO envuelve todo en BEGIN/COMMIT (cada sentencia auto-commit).
-- Por eso la pausa de onboard/publish se activa en el paso 0, antes del resto.

-- ---------------------------------------------------------------------------
-- 0) Pausa dura inmediata de generación de guías + publicación (NO stock)
--     Los cron llaman estos RPC; al reemplazarlos por no-op, las Edge *viejas*
--     dejan de invocarse aunque aún no exista pause_guide_and_publish.
--     Ejecuciones Edge ya en curso pueden terminar; no se abortan mid-flight.
--     meli-sync / rpc_meli_sync_trigger NO se toca.
-- ---------------------------------------------------------------------------
create or replace function public.rpc_meli_onboard_trigger()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions', 'net'
as $function$
begin
  -- 420 paso 0: pausa dura hasta el paso 13 (flag + triggers con chequeo).
  return;
end;
$function$;

create or replace function public.rpc_meli_publish_trigger()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions', 'net'
as $function$
begin
  -- 420 paso 0: pausa dura hasta el paso 13 (flag + triggers con chequeo).
  return;
end;
$function$;

revoke all on function public.rpc_meli_onboard_trigger() from public, anon, authenticated;
revoke all on function public.rpc_meli_publish_trigger() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1) Columnas en size_charts
-- ---------------------------------------------------------------------------
alter table public.size_charts
  add column if not exists table_content_hash text,
  add column if not exists guide_content_hash text,
  add column if not exists ml_revision integer,
  add column if not exists algorithm_id text not null default 'mapFootToSizes@v1';

comment on column public.size_charts.table_content_hash is
  '420: hash del contenido local (filas+measure_type+foot_allowance_cm). Name/notes/archive no entran.';
comment on column public.size_charts.guide_content_hash is
  '420: hash de la guía ML efectiva (tabla + holgura efectiva + fingerprint foot_size_standard + algorithm_id).';
comment on column public.size_charts.ml_revision is
  '420: contador de orden ML; sube solo si cambia guide_content_hash. Distinto de version (lock optimista).';
comment on column public.size_charts.algorithm_id is
  '420: id del motor ML; hoy mapFootToSizes@v1.';

-- ---------------------------------------------------------------------------
-- 2) Columnas en meli_size_charts + índice de reutilización
-- ---------------------------------------------------------------------------
alter table public.meli_size_charts
  add column if not exists guide_content_hash text,
  add column if not exists table_content_hash text,
  add column if not exists ml_revision integer,
  add column if not exists algorithm_id text,
  add column if not exists reference_fingerprint text,
  add column if not exists effective_allowance_cm numeric(3,1),
  add column if not exists payload_fingerprint text,
  add column if not exists hash_status text
    check (hash_status is null or hash_status in ('verified', 'incompatible', 'unreconstructable', 'pending_verify'));

comment on column public.meli_size_charts.hash_status is
  '420: verified = guide_content_hash asignado con evidencia; pending_verify = misma version actual pero sin recompute de payload; incompatible = version distinta o payload no usable como actual; unreconstructable = faltan size_map/foot_rows.';

-- La unicidad por version (398) bloquea: mismo size_chart_version con distinto
-- guide_content_hash (p.ej. cambió foot_size_standard / holgura global sin save).
-- Se reemplaza por: legado sin hash (una fila por version) + identidad por hash.
-- fyl-core usa el nombre largo meli_size_charts_chart_version_gender_brand_domain_key
-- (398 documentó que el nombre puede diferir de meli_size_charts_domain_uniq).
do $$
declare
  v_con text;
begin
  if exists (
    select 1 from pg_constraint
     where conrelid = 'public.meli_size_charts'::regclass
       and conname = 'meli_size_charts_domain_uniq'
  ) then
    alter table public.meli_size_charts drop constraint meli_size_charts_domain_uniq;
  end if;

  for v_con in
    select c.conname
      from pg_constraint c
     where c.conrelid = 'public.meli_size_charts'::regclass
       and c.contype = 'u'
       and pg_get_constraintdef(c.oid) =
           'UNIQUE (size_chart_id, size_chart_version, gender, brand, domain_id)'
  loop
    execute format('alter table public.meli_size_charts drop constraint %I', v_con);
  end loop;
end $$;

create unique index if not exists ux_meli_size_charts_legacy_version
  on public.meli_size_charts (size_chart_id, size_chart_version, gender, brand, domain_id)
  where guide_content_hash is null;

-- Reutilización de guías created por identidad efectiva.
create unique index if not exists ux_meli_size_charts_guide_reuse
  on public.meli_size_charts (size_chart_id, guide_content_hash, gender, brand, domain_id)
  where guide_content_hash is not null and status = 'created';

-- Evita dos pending concurrentes con el mismo hash (reduce doble alta en ML).
create unique index if not exists ux_meli_size_charts_guide_pending
  on public.meli_size_charts (size_chart_id, guide_content_hash, gender, brand, domain_id)
  where guide_content_hash is not null and status = 'pending';

-- ---------------------------------------------------------------------------
-- 3) meli_listings.meli_size_chart_id (nullable; sin backfill forzado)
-- ---------------------------------------------------------------------------
alter table public.meli_listings
  add column if not exists meli_size_chart_id uuid references public.meli_size_charts(id) on delete set null;

create index if not exists ix_meli_listings_meli_size_chart_id
  on public.meli_listings (meli_size_chart_id)
  where meli_size_chart_id is not null;

-- ---------------------------------------------------------------------------
-- 4) Helpers de canonicalización / hash
-- ---------------------------------------------------------------------------
create or replace function public.fn_size_key(p_label text)
returns text
language sql
immutable
as $$
  select lower(replace(regexp_replace(btrim(coalesce(p_label, '')), '[[:space:]]+', '', 'g'), ',', '.'));
$$;

create or replace function public.fn_foot_standard_fingerprint()
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(
    string_agg(size::text || '=' || to_char(foot_cm, 'FM999990.0'), ',' order by size),
    ''
  )
  from public.foot_size_standard;
$$;

create or replace function public.fn_size_chart_table_content_canonical(p_chart_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  v_type text;
  v_all text;
  v_rows text;
begin
  select measure_type,
         case when foot_allowance_cm is null then 'null' else to_char(foot_allowance_cm, 'FM999990.0') end
    into v_type, v_all
    from public.size_charts where id = p_chart_id;
  if v_type is null then
    return null;
  end if;
  select coalesce(
    string_agg(
      public.fn_size_key(r.size_label) || '=' ||
        case when r.measure_cm is null then 'null' else to_char(r.measure_cm, 'FM999990.00') end,
      ',' order by public.fn_size_key(r.size_label)
    ),
    ''
  ) into v_rows
  from public.size_chart_rows r where r.size_chart_id = p_chart_id;
  return 'v1|' || v_type || '|allowance:' || v_all || '|rows:' || v_rows;
end;
$fn$;

create or replace function public.fn_size_chart_refresh_hashes(p_chart_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  v_table_canon text;
  v_table_hash text;
  v_eff numeric;
  v_ref text;
  v_algo text;
  v_guide_canon text;
  v_guide_hash text;
  v_old_guide text;
  v_ml_rev integer;
  v_version integer;
begin
  select algorithm_id, guide_content_hash, coalesce(ml_revision, version), version,
         case
           when measure_type = 'largo_plantilla' then coalesce(
             foot_allowance_cm,
             (select insole_to_foot_cm from public.meli_settings where id)
           )
           else 0
         end
    into v_algo, v_old_guide, v_ml_rev, v_version, v_eff
    from public.size_charts where id = p_chart_id
    for no key update;
  if not found then
    raise exception 'SIZE_CHART_NOT_FOUND' using errcode = 'P0001';
  end if;

  v_table_canon := public.fn_size_chart_table_content_canonical(p_chart_id);
  v_table_hash := md5(v_table_canon);
  v_ref := md5(public.fn_foot_standard_fingerprint());
  v_algo := coalesce(nullif(v_algo, ''), 'mapFootToSizes@v1');
  v_guide_canon := format(
    'v1|algo:%s|eff_allowance:%s|ref:%s|table:%s',
    v_algo,
    to_char(coalesce(v_eff, 0), 'FM999990.0'),
    v_ref,
    v_table_canon
  );
  v_guide_hash := md5(v_guide_canon);

  if v_old_guide is distinct from v_guide_hash then
    v_ml_rev := coalesce(v_ml_rev, v_version, 0) + case when v_old_guide is null then 0 else 1 end;
    if v_old_guide is null then
      v_ml_rev := coalesce(v_version, 1);
    end if;
  end if;

  update public.size_charts
     set table_content_hash = v_table_hash,
         guide_content_hash = v_guide_hash,
         ml_revision = v_ml_rev,
         algorithm_id = v_algo
   where id = p_chart_id;

  return jsonb_build_object(
    'table_content_hash', v_table_hash,
    'guide_content_hash', v_guide_hash,
    'ml_revision', v_ml_rev,
    'effective_allowance_cm', v_eff,
    'reference_fingerprint', v_ref,
    'algorithm_id', v_algo
  );
end;
$fn$;

revoke all on function public.fn_size_key(text) from public, anon;
revoke all on function public.fn_foot_standard_fingerprint() from public, anon, authenticated;
revoke all on function public.fn_size_chart_table_content_canonical(uuid) from public, anon, authenticated;
revoke all on function public.fn_size_chart_refresh_hashes(uuid) from public, anon, authenticated;
grant execute on function public.fn_foot_standard_fingerprint() to service_role;
grant execute on function public.fn_size_chart_table_content_canonical(uuid) to service_role, authenticated;
grant execute on function public.fn_size_chart_refresh_hashes(uuid) to service_role, authenticated;

-- ---------------------------------------------------------------------------
-- 5) Backfill size_charts (contenido actual)
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in select id from public.size_charts loop
    perform public.fn_size_chart_refresh_hashes(r.id);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 6) Backfill meli_size_charts (clasificación histórica; NO inventa hashes)
-- ---------------------------------------------------------------------------
-- Política:
--  * unreconstructable: falta size_map o foot_rows → guide_content_hash NULL
--  * incompatible: hay payload pero size_chart_version <> version actual → hash NULL
--  * pending_verify: misma version actual + payload presente, PERO sin recompute de
--    mapFootToSizes en SQL → NO se copia el guide_content_hash actual (evitar falso verified)
--  * verified: solo se asigna más adelante cuando Edge/admin confirmen paridad de payload
--    (o un job de verificación explícito). El backfill NUNCA marca verified.
update public.meli_size_charts m
   set payload_fingerprint = md5(
         coalesce(m.size_map::text, '') || '|' ||
         coalesce(m.foot_rows::text, '') || '|' ||
         coalesce(m.allowance_cm::text, '')
       ),
       algorithm_id = coalesce(m.algorithm_id, 'mapFootToSizes@v1'),
       hash_status = case
         when m.size_map is null or m.foot_rows is null then 'unreconstructable'
         when exists (
           select 1 from public.size_charts c
            where c.id = m.size_chart_id
              and c.version = m.size_chart_version
         ) then 'pending_verify'
         else 'incompatible'
       end,
       guide_content_hash = null, -- nunca copiar hash actual sin evidencia de payload
       table_content_hash = null,
       ml_revision = m.size_chart_version,
       effective_allowance_cm = m.allowance_cm
 where m.hash_status is null;

-- ---------------------------------------------------------------------------
-- 7) RPC save: p_allowance opcional + refresh hashes (ml_revision solo si cambia guía)
-- ---------------------------------------------------------------------------
drop function if exists public.rpc_admin_save_size_chart(uuid, integer, text, text, text, jsonb);

create or replace function public.rpc_admin_save_size_chart(
  p_id uuid,
  p_expected_version integer,
  p_name text,
  p_measure_type text,
  p_notes text,
  p_rows jsonb,
  p_allowance numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_notes text;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_row jsonb;
  v_idx integer := 0;
  v_label text;
  v_key text;
  v_measure numeric;
  v_keys text[] := '{}';
  v_labels text[] := '{}';
  v_measures numeric[] := '{}';
  v_complete boolean;
  v_chart_id uuid;
  v_version integer;
  v_current_version integer;
  v_in_use integer := 0;
  v_constraint text;
  v_hashes jsonb;
begin
  perform public.fn_size_chart_assert_permission('edit');

  if p_allowance is not null and (p_allowance < 0 or p_allowance > 3) then
    raise exception 'SIZE_CHART_INVALID: la holgura debe estar entre 0 y 3 cm.' using errcode = '22023';
  end if;

  v_name := btrim(regexp_replace(coalesce(p_name, ''), '[[:space:]]+', ' ', 'g'));
  if char_length(v_name) < 1 or char_length(v_name) > 80 then
    raise exception 'SIZE_CHART_INVALID_NAME: el nombre es obligatorio (máximo 80 caracteres).'
      using errcode = 'P0001';
  end if;

  if p_measure_type is null or p_measure_type not in ('largo_plantilla', 'largo_pie') then
    raise exception 'SIZE_CHART_INVALID_MEASURE_TYPE: tipo de medida inválido.' using errcode = 'P0001';
  end if;

  v_notes := nullif(btrim(coalesce(p_notes, '')), '');
  if v_notes is not null and char_length(v_notes) > 500 then
    raise exception 'SIZE_CHART_INVALID_NOTES: las notas admiten hasta 500 caracteres.' using errcode = 'P0001';
  end if;

  if jsonb_typeof(v_rows) <> 'array' then
    raise exception 'SIZE_CHART_INVALID_ROWS: formato de filas inválido.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(v_rows) > 40 then
    raise exception 'SIZE_CHART_INVALID_ROWS: máximo 40 talles por tabla.' using errcode = 'P0001';
  end if;

  for v_row in select e.value from jsonb_array_elements(v_rows) e loop
    v_idx := v_idx + 1;
    if jsonb_typeof(v_row) <> 'object' then
      raise exception 'SIZE_CHART_INVALID_ROWS: fila % con formato inválido.', v_idx using errcode = 'P0001';
    end if;
    v_label := btrim(regexp_replace(
                 regexp_replace(coalesce(v_row->>'size_label', ''), '[[:space:]]+', ' ', 'g'),
                 '[[:space:]]*/[[:space:]]*', '/', 'g'));
    if char_length(v_label) < 1 or char_length(v_label) > 12 or v_label ~ '[[:cntrl:]]' then
      raise exception 'SIZE_CHART_INVALID_SIZE: el talle de la fila % es inválido (1 a 12 caracteres).', v_idx
        using errcode = 'P0001';
    end if;
    v_key := public.fn_size_key(v_label);
    if v_key = any (v_keys) then
      raise exception 'SIZE_CHART_DUPLICATE_SIZE: el talle % está repetido.', v_label using errcode = 'P0001';
    end if;
    if not (v_row ? 'measure_cm') or jsonb_typeof(v_row->'measure_cm') = 'null' then
      v_measure := null;
    elsif jsonb_typeof(v_row->'measure_cm') <> 'number' then
      raise exception 'SIZE_CHART_INVALID_MEASURE: la medida del talle % debe ser numérica.', v_label
        using errcode = 'P0001';
    else
      v_measure := (v_row->>'measure_cm')::numeric;
      if v_measure <> round(v_measure, 2) or v_measure < 5 or v_measure > 40 then
        raise exception 'SIZE_CHART_INVALID_MEASURE: la medida del talle % debe estar entre 5 y 40 cm (hasta 2 decimales).', v_label
          using errcode = 'P0001';
      end if;
    end if;
    v_keys := array_append(v_keys, v_key);
    v_labels := array_append(v_labels, v_label);
    v_measures := array_append(v_measures, v_measure);
  end loop;

  v_complete := v_idx > 0 and array_position(v_measures, null) is null;

  begin
    if p_id is null then
      insert into public.size_charts (name, measure_type, notes, foot_allowance_cm, created_by, updated_by)
      values (
        v_name, p_measure_type, v_notes,
        case when p_measure_type = 'largo_plantilla' then round(p_allowance, 1) else null end,
        v_uid, v_uid
      )
      returning id, version into v_chart_id, v_version;
    else
      select c.version into v_current_version
        from public.size_charts c where c.id = p_id for no key update;
      if not found then
        raise exception 'SIZE_CHART_NOT_FOUND: la tabla de talles no existe.' using errcode = 'P0001';
      end if;
      if p_expected_version is null or v_current_version <> p_expected_version then
        raise exception 'SIZE_CHART_VERSION_CONFLICT: otra persona modificó esta tabla. Recargala antes de guardar.'
          using errcode = 'P0001';
      end if;
      select count(*) into v_in_use from public.products pr where pr.size_chart_id = p_id;
      if v_in_use > 0 and not v_complete then
        raise exception 'SIZE_CHART_IN_USE_INCOMPLETE: la tabla está asignada a % producto(s); completá todas las medidas.', v_in_use
          using errcode = 'P0001';
      end if;

      update public.size_charts c
         set name = v_name,
             measure_type = p_measure_type,
             notes = v_notes,
             foot_allowance_cm = case
               when p_measure_type <> 'largo_plantilla' then null
               when p_allowance is null then c.foot_allowance_cm
               else round(p_allowance, 1)
             end,
             version = c.version + 1,
             updated_at = now(),
             updated_by = v_uid
       where c.id = p_id
      returning c.id, c.version into v_chart_id, v_version;

      delete from public.size_chart_rows r where r.size_chart_id = p_id;
    end if;

    insert into public.size_chart_rows (size_chart_id, position, size_label, measure_cm)
    select v_chart_id, t.ord::smallint, t.label, t.measure
      from unnest(v_labels, v_measures) with ordinality as t(label, measure, ord);
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'ux_size_charts_name_lower' then
        raise exception 'SIZE_CHART_NAME_TAKEN: ya existe una tabla llamada "%".', v_name using errcode = 'P0001';
      end if;
      raise;
  end;

  v_hashes := public.fn_size_chart_refresh_hashes(v_chart_id);

  return jsonb_build_object(
    'id', v_chart_id,
    'version', v_version,
    'is_complete', v_complete,
    'rows_count', v_idx,
    'products_count', v_in_use,
    'ml_revision', v_hashes->>'ml_revision',
    'table_content_hash', v_hashes->>'table_content_hash',
    'guide_content_hash', v_hashes->>'guide_content_hash'
  );
end;
$$;

revoke all on function public.rpc_admin_save_size_chart(uuid, integer, text, text, text, jsonb, numeric)
  from public, anon, service_role;
grant execute on function public.rpc_admin_save_size_chart(uuid, integer, text, text, text, jsonb, numeric)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 8) Archivar / allowance: version++ siempre; ml_revision solo si cambia guía
-- ---------------------------------------------------------------------------
create or replace function public.rpc_admin_set_size_chart_archived(
  p_id uuid,
  p_expected_version integer,
  p_archived boolean
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_current_version integer;
  v_version integer;
  v_archived_at timestamptz;
begin
  perform public.fn_size_chart_assert_permission('edit');
  if p_archived is null then
    raise exception 'SIZE_CHART_INVALID_ARCHIVED: falta indicar si se archiva o se reactiva.' using errcode = 'P0001';
  end if;
  select c.version into v_current_version from public.size_charts c where c.id = p_id for no key update;
  if not found then
    raise exception 'SIZE_CHART_NOT_FOUND: la tabla de talles no existe.' using errcode = 'P0001';
  end if;
  if p_expected_version is null or v_current_version <> p_expected_version then
    raise exception 'SIZE_CHART_VERSION_CONFLICT: otra persona modificó esta tabla. Recargala antes de guardar.'
      using errcode = 'P0001';
  end if;
  -- Archivar no cambia guide_content_hash: ml_revision intacto; version sube (lock).
  update public.size_charts c
     set archived_at = case when p_archived then coalesce(c.archived_at, now()) else null end,
         version = c.version + 1,
         updated_at = now(),
         updated_by = auth.uid()
   where c.id = p_id
  returning c.version, c.archived_at into v_version, v_archived_at;
  return jsonb_build_object('id', p_id, 'version', v_version, 'archived_at', v_archived_at);
end;
$$;

create or replace function public.rpc_admin_set_size_chart_allowance(
  p_id uuid, p_expected_version integer, p_allowance numeric
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  v_uid uuid := auth.uid();
  v_cur integer;
  v_old numeric;
  v_new integer;
  v_hashes jsonb;
begin
  perform public.fn_size_chart_assert_permission('edit');
  if p_allowance is not null and (p_allowance < 0 or p_allowance > 3) then
    raise exception 'SIZE_CHART_INVALID: la holgura debe estar entre 0 y 3 cm.' using errcode = '22023';
  end if;
  select c.version, c.foot_allowance_cm into v_cur, v_old
    from public.size_charts c where c.id = p_id for no key update;
  if not found then
    raise exception 'SIZE_CHART_NOT_FOUND: la tabla de talles no existe.' using errcode = 'P0001';
  end if;
  if p_expected_version is null or v_cur <> p_expected_version then
    raise exception 'SIZE_CHART_VERSION_CONFLICT: otra persona modificó esta tabla. Recargala antes de guardar.'
      using errcode = 'P0001';
  end if;
  if v_old is not distinct from round(p_allowance, 1) then
    return jsonb_build_object('id', p_id, 'version', v_cur, 'changed', false);
  end if;
  update public.size_charts c
     set foot_allowance_cm = round(p_allowance, 1), version = c.version + 1, updated_at = now(), updated_by = v_uid
   where c.id = p_id
  returning c.version into v_new;
  v_hashes := public.fn_size_chart_refresh_hashes(p_id);
  return jsonb_build_object(
    'id', p_id, 'version', v_new, 'changed', true,
    'ml_revision', v_hashes->>'ml_revision',
    'guide_content_hash', v_hashes->>'guide_content_hash'
  );
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 9) Impacto ML (solo lectura)
-- ---------------------------------------------------------------------------
create or replace function public.rpc_admin_size_chart_ml_impact(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
begin
  perform public.fn_size_chart_assert_permission('view');
  return jsonb_build_object(
    'products', (select count(*) from public.products where size_chart_id = p_id),
    'guides_total', (select count(*) from public.meli_size_charts where size_chart_id = p_id),
    'guides_created', (select count(*) from public.meli_size_charts where size_chart_id = p_id and status = 'created'),
    'guides_verified', (select count(*) from public.meli_size_charts where size_chart_id = p_id and hash_status = 'verified'),
    'guides_pending_verify', (select count(*) from public.meli_size_charts where size_chart_id = p_id and hash_status = 'pending_verify'),
    'guides_incompatible', (select count(*) from public.meli_size_charts where size_chart_id = p_id and hash_status = 'incompatible'),
    'guides_unreconstructable', (select count(*) from public.meli_size_charts where size_chart_id = p_id and hash_status = 'unreconstructable'),
    'listings_linked', (select count(*) from public.meli_listings where meli_size_chart_id in (
      select id from public.meli_size_charts where size_chart_id = p_id)),
    'current_guide_content_hash', (select guide_content_hash from public.size_charts where id = p_id),
    'ml_revision', (select ml_revision from public.size_charts where id = p_id)
  );
end;
$fn$;

revoke all on function public.rpc_admin_size_chart_ml_impact(uuid) from public, anon;
grant execute on function public.rpc_admin_size_chart_ml_impact(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10) fn_meli_onboard_next: también expone ml_revision / guide_content_hash
-- ---------------------------------------------------------------------------
create or replace function public.fn_meli_onboard_next()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  v_p   record;
  v_cat record;
  v_ver integer;
  v_ml_rev integer;
  v_ghash text;
  v_mt  text;
begin
  select p.id, p.name, p.meli_gender, p.meli_brand, p.size_chart_id, p.weight_kg, p.width_cm, p.height_cm, p.length_cm
    into v_p
    from public.products p
   where p.meli_enabled
     and p.category = 'Calzado'
     and p.status = 'active'
     and p.meli_gender is not null
     and coalesce(array_length(public.fn_product_meli_missing(p.id), 1), 0) = 0
     and exists (
       select 1 from public.product_variants v
         join public.variant_sizes s on s.variant_id = v.id
        where v.product_id = p.id and v.active and s.sku is not null and btrim(s.sku) <> ''
          and not exists (select 1 from public.meli_listings l where l.variant_id = v.id and l.size = s.size))
     and not exists (
       select 1 from public.meli_onboard_issues i
        where i.product_id = p.id and i.resolved_at is null
          and (
            i.kind in (
              'guia_historica_pendiente_verificar',
              'guia_publicada_indeterminada',
              'guia_de_talles_dispar'
            )
            or i.last_seen_at > now() - interval '6 hours'
          ))
   order by p.created_at
   limit 1;
  if not found then
    return null;
  end if;

  select * into v_cat from public.fn_meli_category_for(v_p.id);
  select s.version, s.ml_revision, s.guide_content_hash, s.measure_type
    into v_ver, v_ml_rev, v_ghash, v_mt
    from public.size_charts s where s.id = v_p.size_chart_id;

  return jsonb_build_object(
    'product_id', v_p.id, 'name', v_p.name, 'gender', v_p.meli_gender,
    'brand', coalesce(nullif(btrim(v_p.meli_brand), ''), 'FYL'),
    'size_chart_id', v_p.size_chart_id,
    'size_chart_version', v_ver,
    'ml_revision', v_ml_rev,
    'guide_content_hash', v_ghash,
    'measure_type', v_mt,
    'weight_g', round(v_p.weight_kg * 1000), 'width_cm', v_p.width_cm, 'height_cm', v_p.height_cm, 'length_cm', v_p.length_cm,
    'ml_category_id', v_cat.ml_category_id, 'category_review', coalesce(v_cat.review, false),
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object('variant_id', v.id, 'size', s.size, 'sku', s.sku, 'price', v.price)
                                order by v.color, s.size), '[]'::jsonb)
        from public.product_variants v
        join public.variant_sizes s on s.variant_id = v.id
       where v.product_id = v_p.id and v.active and s.sku is not null and btrim(s.sku) <> ''
         and not exists (select 1 from public.meli_listings l where l.variant_id = v.id and l.size = s.size))
  );
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 11) Soft-link conservador: meli_listings.meli_size_chart_id desde SIZE_GRID_ID
--     Solo cuando hay exactamente UNA fila meli_size_charts created con ese ml_chart_id.
--     No modifica publicaciones en ML ni stock.
-- ---------------------------------------------------------------------------
update public.meli_listings l
   set meli_size_chart_id = x.guide_id
  from (
    select l2.id as listing_id,
           (
             select m.id
               from public.meli_size_charts m
              where m.status = 'created'
                and m.ml_chart_id = (
                  select a->>'value_name'
                    from jsonb_array_elements(coalesce(l2.ml_response->'attributes', '[]'::jsonb)) a
                   where a->>'id' = 'SIZE_GRID_ID'
                   limit 1
                )
              order by m.created_at desc nulls last
              limit 1
           ) as guide_id,
           (
             select count(*)::int
               from public.meli_size_charts m
              where m.status = 'created'
                and m.ml_chart_id = (
                  select a->>'value_name'
                    from jsonb_array_elements(coalesce(l2.ml_response->'attributes', '[]'::jsonb)) a
                   where a->>'id' = 'SIZE_GRID_ID'
                   limit 1
                )
           ) as n_guides
      from public.meli_listings l2
     where l2.status = 'published'
       and l2.meli_size_chart_id is null
       and l2.ml_response is not null
  ) x
 where l.id = x.listing_id
   and x.n_guides = 1
   and x.guide_id is not null
   and l.meli_size_chart_id is null;

-- ---------------------------------------------------------------------------
-- 12) Auto-refresh de hashes (no depender de llamada manual)
--     - foot_size_standard cambia → refresca todas las tablas
--     - meli_settings.insole_to_foot_cm → solo tablas largo_plantilla con holgura NULL
-- ---------------------------------------------------------------------------
create or replace function public.fn_size_charts_refresh_all_hashes()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  r record;
  n integer := 0;
begin
  for r in select id from public.size_charts loop
    perform public.fn_size_chart_refresh_hashes(r.id);
    n := n + 1;
  end loop;
  return n;
end;
$fn$;

create or replace function public.fn_size_charts_refresh_hashes_using_global_allowance()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  r record;
  n integer := 0;
begin
  for r in
    select id from public.size_charts
     where measure_type = 'largo_plantilla' and foot_allowance_cm is null
  loop
    perform public.fn_size_chart_refresh_hashes(r.id);
    n := n + 1;
  end loop;
  return n;
end;
$fn$;

create or replace function public.tg_foot_size_standard_refresh_hashes()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
begin
  perform public.fn_size_charts_refresh_all_hashes();
  return null;
end;
$fn$;

create or replace function public.tg_meli_settings_refresh_hashes()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
begin
  if tg_op = 'UPDATE' and new.insole_to_foot_cm is distinct from old.insole_to_foot_cm then
    perform public.fn_size_charts_refresh_hashes_using_global_allowance();
  end if;
  return new;
end;
$fn$;

drop trigger if exists trg_foot_size_standard_refresh_hashes on public.foot_size_standard;
create trigger trg_foot_size_standard_refresh_hashes
  after insert or update or delete on public.foot_size_standard
  for each statement
  execute function public.tg_foot_size_standard_refresh_hashes();

drop trigger if exists trg_meli_settings_refresh_hashes on public.meli_settings;
create trigger trg_meli_settings_refresh_hashes
  after update on public.meli_settings
  for each row
  execute function public.tg_meli_settings_refresh_hashes();

revoke all on function public.fn_size_charts_refresh_all_hashes() from public, anon, authenticated;
revoke all on function public.fn_size_charts_refresh_hashes_using_global_allowance() from public, anon, authenticated;
grant execute on function public.fn_size_charts_refresh_all_hashes() to service_role;
grant execute on function public.fn_size_charts_refresh_hashes_using_global_allowance() to service_role;

-- ---------------------------------------------------------------------------
-- 13) Flag de pausa + triggers con chequeo (relevo de la pausa dura del paso 0)
--     Orden obligatorio: columna → pause=true → helper → triggers con flag.
--     default true evita ventana con flag false tras ADD COLUMN.
--     meli-sync intacto. Reanudar solo tras deploy+verify:
--       update public.meli_settings set pause_guide_and_publish = false where id;
-- ---------------------------------------------------------------------------
alter table public.meli_settings
  add column if not exists pause_guide_and_publish boolean not null default true;

comment on column public.meli_settings.pause_guide_and_publish is
  '420: si true, rpc_meli_onboard/publish_trigger no llaman Edge; meli-sync sigue. Reanudar solo tras deploy+verify.';

-- Activa pausa ANTES de instalar triggers que leen el flag (singleton id=true).
update public.meli_settings
   set pause_guide_and_publish = true
 where id;

create or replace function public.fn_meli_guide_publish_paused()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(
    (select pause_guide_and_publish from public.meli_settings where id),
    true
  );
$$;

revoke all on function public.fn_meli_guide_publish_paused() from public, anon, authenticated;
grant execute on function public.fn_meli_guide_publish_paused() to service_role;

-- Misma URL/body que 396; early-return por pausa (estado post-paso-0: pausado).
create or replace function public.rpc_meli_onboard_trigger()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions', 'net'
as $function$
begin
  if public.fn_meli_guide_publish_paused() then
    return;
  end if;
  perform net.http_post(
    url := 'https://dtfznewwvsadkorxwzft.supabase.co/functions/v1/meli-onboard',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
end;
$function$;

create or replace function public.rpc_meli_publish_trigger()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog', 'extensions', 'net'
as $function$
begin
  if public.fn_meli_guide_publish_paused() then
    return;
  end if;
  if exists (select 1 from public.meli_listings where status = 'pending' and error is null) then
    perform net.http_post(
      url := 'https://dtfznewwvsadkorxwzft.supabase.co/functions/v1/meli-publish',
      headers := jsonb_build_object('Content-Type', 'application/json'),
      body := '{"process_pending": true}'::jsonb
    );
  end if;
end;
$function$;

revoke all on function public.rpc_meli_onboard_trigger() from public, anon, authenticated;
revoke all on function public.rpc_meli_publish_trigger() from public, anon, authenticated;

-- Asegura pausa true al cierre (por si ADD COLUMN IF NOT EXISTS no aplicó default en fila previa).
update public.meli_settings
   set pause_guide_and_publish = true
 where id;

notify pgrst, 'reload schema';
