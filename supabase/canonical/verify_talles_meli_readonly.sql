-- =============================================================================
-- verify_talles_meli_readonly.sql
-- SOLO LECTURA. Ejecutar en SQL Editor de fyl-core (proyecto dtfznewwvsadkorxwzft).
-- Objetivo: estado real PRE-420 para auditar compatibilidad de la migración.
-- No INSERT/UPDATE/DELETE/DDL. No llama RPC de negocio. No ejecuta funciones con side-effects.
-- Cada bloque empieza con un SELECT marcador 'block' para exportar/copiar por secciones.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- BLOQUE 0 — marcador de corrida
-- -----------------------------------------------------------------------------
select 'block_0_meta' as block,
       now() as ran_at,
       current_database() as db,
       current_user as db_user;

-- -----------------------------------------------------------------------------
-- BLOQUE 1 — columnas size_charts (¿402 foot_allowance? ¿420 aún no?)
-- -----------------------------------------------------------------------------
select 'block_1_size_charts_columns' as block,
       column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'size_charts'
 order by ordinal_position;

-- -----------------------------------------------------------------------------
-- BLOQUE 2 — columnas size_chart_rows
-- -----------------------------------------------------------------------------
select 'block_2_size_chart_rows_columns' as block,
       column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'size_chart_rows'
 order by ordinal_position;

-- -----------------------------------------------------------------------------
-- BLOQUE 3 — columnas meli_size_charts
-- -----------------------------------------------------------------------------
select 'block_3_meli_size_charts_columns' as block,
       column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'meli_size_charts'
 order by ordinal_position;

-- -----------------------------------------------------------------------------
-- BLOQUE 4 — columnas products (talles / ML)
-- -----------------------------------------------------------------------------
select 'block_4_products_meli_columns' as block,
       column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'products'
   and column_name in (
     'size_chart_id', 'meli_enabled', 'meli_brand', 'meli_gender', 'meli_genero', 'meli_category_id'
   )
 order by column_name;

-- -----------------------------------------------------------------------------
-- BLOQUE 5 — columnas meli_listings (¿meli_size_chart_id?)
-- -----------------------------------------------------------------------------
select 'block_5_meli_listings_columns' as block,
       column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'meli_listings'
 order by ordinal_position;

-- -----------------------------------------------------------------------------
-- BLOQUE 6 — restricciones UNIQUE / PRIMARY / CHECK / FK (tablas involucradas)
-- -----------------------------------------------------------------------------
select 'block_6_constraints' as block,
       c.conrelid::regclass::text as table_name,
       c.conname as constraint_name,
       c.contype as constraint_type, -- p/u/f/c
       pg_get_constraintdef(c.oid) as definition
  from pg_constraint c
 where c.conrelid in (
         'public.size_charts'::regclass,
         'public.size_chart_rows'::regclass,
         'public.meli_size_charts'::regclass,
         'public.meli_listings'::regclass,
         'public.foot_size_standard'::regclass,
         'public.meli_settings'::regclass
       )
 order by table_name, c.contype, c.conname;

-- -----------------------------------------------------------------------------
-- BLOQUE 7 — índices (incl. únicos parciales)
-- -----------------------------------------------------------------------------
select 'block_7_indexes' as block,
       tablename,
       indexname,
       indexdef
  from pg_indexes
 where schemaname = 'public'
   and tablename in (
     'size_charts', 'size_chart_rows', 'meli_size_charts', 'meli_listings',
     'foot_size_standard', 'meli_settings'
   )
 order by tablename, indexname;

-- -----------------------------------------------------------------------------
-- BLOQUE 8 — firmas de RPC/funciones que 420 toca o depende
-- -----------------------------------------------------------------------------
select 'block_8_function_signatures' as block,
       p.proname as name,
       pg_get_function_identity_arguments(p.oid) as identity_args,
       pg_get_function_result(p.oid) as result_type,
       p.prosecdef as security_definer,
       p.provolatile as volatility, -- i/s/v
       oidvectortypes(p.proargtypes) as arg_types
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in (
     'rpc_admin_size_charts_overview',
     'rpc_admin_get_size_chart',
     'rpc_admin_save_size_chart',
     'rpc_admin_set_size_chart_archived',
     'rpc_admin_delete_size_chart',
     'rpc_admin_set_size_chart_allowance',
     'rpc_admin_foot_reference',
     'rpc_admin_size_chart_ml_impact',
     'fn_size_chart_assert_permission',
     'fn_product_meli_missing',
     'fn_product_meli_missing_for',
     'fn_meli_onboard_next',
     'fn_meli_desired_state',
     'fn_size_key',
     'fn_foot_standard_fingerprint',
     'fn_size_chart_table_content_canonical',
     'fn_size_chart_refresh_hashes'
   )
 order by p.proname, identity_args;

-- -----------------------------------------------------------------------------
-- BLOQUE 9 — OVERLOADS de rpc_admin_save_size_chart (crítico para p_allowance)
-- -----------------------------------------------------------------------------
select 'block_9_save_overloads' as block,
       p.oid,
       pg_get_function_identity_arguments(p.oid) as identity_args,
       pg_get_functiondef(p.oid) is not null as has_def
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname = 'rpc_admin_save_size_chart'
 order by identity_args;

-- -----------------------------------------------------------------------------
-- BLOQUE 10 — permisos EXECUTE de esas funciones
-- -----------------------------------------------------------------------------
select 'block_10_function_privileges' as block,
       r.routine_name as name,
       r.specific_name,
       p.grantee,
       p.privilege_type
  from information_schema.routine_privileges p
  join information_schema.routines r
    on r.specific_name = p.specific_name
   and r.specific_schema = p.specific_schema
 where p.specific_schema = 'public'
   and r.routine_name in (
     'rpc_admin_size_charts_overview',
     'rpc_admin_get_size_chart',
     'rpc_admin_save_size_chart',
     'rpc_admin_set_size_chart_archived',
     'rpc_admin_delete_size_chart',
     'rpc_admin_set_size_chart_allowance',
     'rpc_admin_foot_reference',
     'fn_meli_onboard_next'
   )
   and p.grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC', 'postgres')
 order by name, grantee, privilege_type;

-- -----------------------------------------------------------------------------
-- BLOQUE 11 — dependencias de funciones a reemplazar (quién las usa)
-- -----------------------------------------------------------------------------
select 'block_11_function_deps' as block,
       dependent.proname as dependent_function,
       source.proname as depends_on
  from pg_depend d
  join pg_proc source on source.oid = d.refobjid
  join pg_proc dependent on dependent.oid = d.objid
  join pg_namespace ns on ns.oid = source.pronamespace
  join pg_namespace nd on nd.oid = dependent.pronamespace
 where ns.nspname = 'public'
   and nd.nspname = 'public'
   and source.proname in (
     'rpc_admin_save_size_chart',
     'rpc_admin_set_size_chart_allowance',
     'rpc_admin_set_size_chart_archived',
     'fn_meli_onboard_next'
   )
 order by depends_on, dependent_function;

-- -----------------------------------------------------------------------------
-- BLOQUE 12 — políticas RLS
-- -----------------------------------------------------------------------------
select 'block_12_rls_policies' as block,
       schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
  from pg_policies
 where schemaname = 'public'
   and tablename in (
     'size_charts', 'size_chart_rows', 'meli_size_charts', 'meli_listings',
     'foot_size_standard', 'meli_settings', 'meli_oauth_tokens', 'meli_onboard_issues'
   )
 order by tablename, policyname;

select 'block_12b_rls_enabled' as block,
       c.relname as table_name,
       c.relrowsecurity as rls_enabled,
       c.relforcerowsecurity as rls_forced
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relname in (
     'size_charts', 'size_chart_rows', 'meli_size_charts', 'meli_listings',
     'foot_size_standard', 'meli_settings', 'meli_oauth_tokens', 'meli_onboard_issues'
   )
 order by table_name;

-- -----------------------------------------------------------------------------
-- BLOQUE 13 — triggers
-- -----------------------------------------------------------------------------
select 'block_13_triggers' as block,
       event_object_table as table_name,
       trigger_name,
       action_timing,
       event_manipulation,
       action_statement
  from information_schema.triggers
 where event_object_schema = 'public'
   and event_object_table in ('products', 'size_charts', 'size_chart_rows', 'meli_listings', 'meli_size_charts')
 order by table_name, trigger_name;

-- -----------------------------------------------------------------------------
-- BLOQUE 14 — grants de tablas
-- -----------------------------------------------------------------------------
select 'block_14_table_grants' as block,
       grantee, table_name, privilege_type
  from information_schema.role_table_grants
 where table_schema = 'public'
   and table_name in (
     'size_charts', 'size_chart_rows', 'meli_size_charts', 'meli_listings',
     'foot_size_standard', 'meli_settings', 'meli_oauth_tokens'
   )
   and grantee in ('anon', 'authenticated', 'service_role', 'postgres')
 order by table_name, grantee, privilege_type;

-- -----------------------------------------------------------------------------
-- BLOQUE 15 — crons meli (SIN command completo: puede traer URLs/headers)
-- -----------------------------------------------------------------------------
select 'block_15_crons_safe' as block,
       jobid,
       jobname,
       schedule,
       active,
       length(command) as command_length,
       left(command, 40) as command_prefix_safe,
       (command ilike '%authorization%' or command ilike '%bearer%' or command ilike '%apikey%') as looks_sensitive
  from cron.job
 where jobname ilike '%meli%'
    or command ilike '%meli%'
 order by jobname;

-- -----------------------------------------------------------------------------
-- BLOQUE 16 — meli_settings (campos no sensibles explícitos)
-- -----------------------------------------------------------------------------
select 'block_16_meli_settings_safe' as block,
       id,
       insole_to_foot_cm,
       updated_at
  from public.meli_settings;

select 'block_16b_pause_column_present' as block,
       exists (
         select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'meli_settings'
            and column_name = 'pause_guide_and_publish'
       ) as has_pause_guide_and_publish;

-- -----------------------------------------------------------------------------
-- BLOQUE 17 — conteos
-- -----------------------------------------------------------------------------
select 'block_17_counts' as block, x.entity, x.n
  from (
    select 'size_charts' as entity, count(*)::bigint as n from public.size_charts
    union all select 'size_charts_archived', count(*) from public.size_charts where archived_at is not null
    union all select 'size_chart_rows', count(*) from public.size_chart_rows
    union all select 'meli_size_charts', count(*) from public.meli_size_charts
    union all select 'meli_size_charts_pending', count(*) from public.meli_size_charts where status = 'pending'
    union all select 'meli_size_charts_created', count(*) from public.meli_size_charts where status = 'created'
    union all select 'meli_size_charts_error', count(*) from public.meli_size_charts where status = 'error'
    union all select 'meli_listings', count(*) from public.meli_listings
    union all select 'meli_listings_published', count(*) from public.meli_listings where status = 'published'
    union all select 'meli_listings_pending', count(*) from public.meli_listings where status = 'pending'
    union all select 'products_with_size_chart', count(*) from public.products where size_chart_id is not null
    union all select 'products_meli_enabled', count(*) from public.products where meli_enabled is true
    union all select 'foot_size_standard', count(*) from public.foot_size_standard
  ) x
 order by entity;

-- -----------------------------------------------------------------------------
-- BLOQUE 18 — foot_size_standard (para fingerprint de guide_content_hash)
-- -----------------------------------------------------------------------------
select 'block_18_foot_size_standard' as block,
       size, foot_cm, note
  from public.foot_size_standard
 order by size;

-- -----------------------------------------------------------------------------
-- BLOQUE 19 — guías vs version actual (síntoma F-2)
-- -----------------------------------------------------------------------------
select 'block_19_guides_vs_current_version' as block,
       m.id as meli_size_chart_row_id,
       m.size_chart_id,
       m.size_chart_version,
       m.gender,
       m.brand,
       m.domain_id,
       m.status,
       m.ml_chart_id,
       m.allowance_cm,
       (m.size_map is not null) as has_size_map,
       (m.foot_rows is not null) as has_foot_rows,
       c.version as current_chart_version,
       c.name as chart_name,
       c.archived_at,
       (c.version = m.size_chart_version) as version_matches_current
  from public.meli_size_charts m
  left join public.size_charts c on c.id = m.size_chart_id
 order by m.created_at desc nulls last
 limit 100;

-- -----------------------------------------------------------------------------
-- BLOQUE 20 — tablas sin guía en su version actual
-- -----------------------------------------------------------------------------
select 'block_20_charts_missing_current_guide' as block,
       c.id, c.name, c.version, c.archived_at,
       (select count(*) from public.meli_size_charts m
         where m.size_chart_id = c.id and m.size_chart_version = c.version) as guides_at_current_version,
       (select count(*) from public.meli_size_charts m where m.size_chart_id = c.id) as guides_total,
       (select count(*) from public.products p where p.size_chart_id = c.id) as products_using
  from public.size_charts c
 order by products_using desc, c.name
 limit 100;

-- -----------------------------------------------------------------------------
-- BLOQUE 21 — posibles duplicados / impacto de cambiar meli_size_charts_domain_uniq
-- -----------------------------------------------------------------------------
select 'block_21a_potential_reuse_collisions' as block,
       size_chart_id, gender, brand, domain_id, status,
       count(*) as n,
       array_agg(id) as row_ids,
       array_agg(size_chart_version) as versions,
       array_agg(ml_chart_id) as ml_chart_ids
  from public.meli_size_charts
 where status = 'created'
 group by size_chart_id, gender, brand, domain_id, status
having count(*) > 1
 order by n desc
 limit 50;

-- Filas que hoy comparten la clave 398 (si n>1, drop+recreate de constraint en rollback es sensible)
select 'block_21b_domain_uniq_key_dupes' as block,
       size_chart_id, size_chart_version, gender, brand, domain_id,
       count(*) as n,
       array_agg(id) as row_ids,
       array_agg(status) as statuses,
       array_agg(ml_chart_id) as ml_chart_ids
  from public.meli_size_charts
 group by size_chart_id, size_chart_version, gender, brand, domain_id
having count(*) > 1
 order by n desc
 limit 50;

select 'block_21c_domain_uniq_constraint' as block,
       c.conname, pg_get_constraintdef(c.oid) as definition
  from pg_constraint c
 where c.conrelid = 'public.meli_size_charts'::regclass
   and c.contype = 'u';

-- -----------------------------------------------------------------------------
-- BLOQUE 22 — reconstrucción de hashes históricos (evidencia disponible)
-- -----------------------------------------------------------------------------
select 'block_22_historical_hash_evidence' as block,
       m.id,
       m.size_chart_id,
       m.size_chart_version,
       m.status,
       m.ml_chart_id,
       (m.size_map is not null) as has_size_map,
       (m.foot_rows is not null) as has_foot_rows,
       m.allowance_cm,
       (c.version = m.size_chart_version) as version_is_current,
       case
         when m.size_map is null or m.foot_rows is null then 'likely_unreconstructable'
         when c.version is distinct from m.size_chart_version then 'likely_incompatible_vs_current'
         else 'same_version_as_current_needs_payload_verify'
       end as provisional_class
  from public.meli_size_charts m
  left join public.size_charts c on c.id = m.size_chart_id
 order by provisional_class, m.created_at desc nulls last
 limit 200;

-- -----------------------------------------------------------------------------
-- BLOQUE 23 — estructura de ml_response (sanitizada; sin volcar body completo)
-- -----------------------------------------------------------------------------
select 'block_23_ml_response_shape' as block,
       m.id,
       m.status,
       m.ml_chart_id,
       jsonb_typeof(m.ml_response) as ml_response_type,
       case
         when m.ml_response is null then null
         when jsonb_typeof(m.ml_response) = 'object' then (
           select array_agg(k order by k)
             from jsonb_object_keys(m.ml_response) k
         )
         else null
       end as ml_response_top_keys,
       (m.ml_response ? 'id') as has_id,
       (m.ml_response ? 'rows') as has_rows,
       case
         when m.ml_response ? 'rows' and jsonb_typeof(m.ml_response->'rows') = 'array'
           then jsonb_array_length(m.ml_response->'rows')
         else null
       end as rows_len
  from public.meli_size_charts m
 where m.ml_response is not null
 order by m.updated_at desc nulls last
 limit 30;

-- -----------------------------------------------------------------------------
-- BLOQUE 24 — PUBLICACIONES (listings) con guía manual 9048106
--   Fuente correcta: meli_listings.ml_response / atributos, NO el count de meli_size_charts.
-- -----------------------------------------------------------------------------
select 'block_24_listings_guide_9048106' as block,
       l.id as listing_id,
       l.status,
       l.ml_item_id,
       l.variant_id,
       l.size,
       coalesce(
         l.ml_response #>> '{attributes}',
         l.ml_response::text
       ) is not null as has_ml_response,
       (
         select a->>'value_name'
           from jsonb_array_elements(coalesce(l.ml_response->'attributes', '[]'::jsonb)) a
          where a->>'id' = 'SIZE_GRID_ID'
          limit 1
       ) as size_grid_id_from_listing
  from public.meli_listings l
 where l.status = 'published'
   and (
     (l.ml_response::text like '%9048106%')
     or exists (
       select 1
         from jsonb_array_elements(coalesce(l.ml_response->'attributes', '[]'::jsonb)) a
        where a->>'id' = 'SIZE_GRID_ID'
          and (a->>'value_name' = '9048106' or a->>'value_id' = '9048106')
     )
   )
 order by l.published_at desc nulls last
 limit 200;

select 'block_24b_count_listings_9048106' as block,
       count(*) as published_listings_with_grid_9048106
  from public.meli_listings l
 where l.status = 'published'
   and (
     (l.ml_response::text like '%9048106%')
     or exists (
       select 1
         from jsonb_array_elements(coalesce(l.ml_response->'attributes', '[]'::jsonb)) a
        where a->>'id' = 'SIZE_GRID_ID'
          and (a->>'value_name' = '9048106' or a->>'value_id' = '9048106')
     )
   );

-- También: filas meli_size_charts que apuntan a ese ml_chart_id (metadato de guía, no ítems)
select 'block_24c_meli_size_charts_rows_9048106' as block,
       id, size_chart_id, size_chart_version, gender, brand, domain_id, status, ml_chart_id
  from public.meli_size_charts
 where ml_chart_id = '9048106';

-- -----------------------------------------------------------------------------
-- BLOQUE 25 — top ml_chart_id por GUÍAS (meli_size_charts) vs por LISTINGS publicados
-- -----------------------------------------------------------------------------
select 'block_25a_top_ml_chart_id_in_guides' as block,
       ml_chart_id, count(*) as guide_rows
  from public.meli_size_charts
 where ml_chart_id is not null
 group by ml_chart_id
 order by guide_rows desc
 limit 30;

select 'block_25b_top_size_grid_id_in_published_listings' as block,
       coalesce(
         (
           select a->>'value_name'
             from jsonb_array_elements(coalesce(l.ml_response->'attributes', '[]'::jsonb)) a
            where a->>'id' = 'SIZE_GRID_ID'
            limit 1
         ),
         'UNKNOWN_OR_MISSING'
       ) as size_grid_id,
       count(*) as published_listings
  from public.meli_listings l
 where l.status = 'published'
 group by 1
 order by published_listings desc
 limit 30;

-- -----------------------------------------------------------------------------
-- BLOQUE 26 — triggers de refresh de hashes (post-420) y crons relevantes
-- -----------------------------------------------------------------------------
select 'block_26_hash_refresh_triggers' as block,
       event_object_table as table_name,
       trigger_name,
       action_timing,
       event_manipulation,
       action_statement
  from information_schema.triggers
 where event_object_schema = 'public'
   and trigger_name in (
     'trg_foot_size_standard_refresh_hashes',
     'trg_meli_settings_refresh_hashes'
   )
 order by trigger_name, event_manipulation;

select 'block_26b_pause_and_pipeline_crons' as block,
       jobname, schedule, active
  from cron.job
 where jobname in ('meli-onboard', 'meli-publish', 'meli-sync', 'meli-token-refresh')
    or jobname ilike '%meli%sync%'
 order by jobname;

-- Post-420: helper de pausa (pre-420 → 0 filas)
select 'block_26c_pause_helper' as block,
       p.proname as name,
       pg_get_function_identity_arguments(p.oid) as identity_args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('fn_meli_guide_publish_paused', 'rpc_meli_onboard_trigger', 'rpc_meli_publish_trigger', 'rpc_meli_sync_trigger')
 order by name;

-- -----------------------------------------------------------------------------
-- BLOQUE 27 — asociación listing↔guía vía SIZE_GRID_ID (válido pre y post 420).
--     La columna meli_size_chart_id solo existe post-420 (ver block_5).
-- -----------------------------------------------------------------------------
select 'block_27a_meli_size_chart_id_column' as block,
       exists (
         select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'meli_listings'
            and column_name = 'meli_size_chart_id'
       ) as has_meli_size_chart_id;

select 'block_27b_listing_guide_via_size_grid' as block, x.metric, x.n
  from (
    select 'published_total' as metric, count(*)::bigint as n
      from public.meli_listings where status = 'published'
    union all
    select 'published_with_size_grid_in_ml_response', count(*)
      from public.meli_listings l
     where l.status = 'published'
       and exists (
         select 1 from jsonb_array_elements(coalesce(l.ml_response->'attributes', '[]'::jsonb)) a
          where a->>'id' = 'SIZE_GRID_ID'
            and coalesce(a->>'value_name', a->>'value_id', '') <> ''
       )
    union all
    select 'published_without_grid_in_ml_response', count(*)
      from public.meli_listings l
     where l.status = 'published'
       and not exists (
         select 1 from jsonb_array_elements(coalesce(l.ml_response->'attributes', '[]'::jsonb)) a
          where a->>'id' = 'SIZE_GRID_ID'
            and coalesce(a->>'value_name', a->>'value_id', '') <> ''
       )
    union all
    select 'published_grid_matches_exactly_one_created_guide', count(*)
      from public.meli_listings l
     where l.status = 'published'
       and (
         select count(*) from public.meli_size_charts m
          where m.status = 'created'
            and m.ml_chart_id = (
              select a->>'value_name'
                from jsonb_array_elements(coalesce(l.ml_response->'attributes', '[]'::jsonb)) a
               where a->>'id' = 'SIZE_GRID_ID'
               limit 1
            )
       ) = 1
  ) x
 order by metric;

-- -----------------------------------------------------------------------------
-- BLOQUE 28 — issues de guía abiertos (post-deploy)
-- -----------------------------------------------------------------------------
select 'block_28_open_guide_issues' as block,
       kind, count(*) as n, max(last_seen_at) as last_seen
  from public.meli_onboard_issues
 where resolved_at is null
   and kind in (
     'guia_historica_pendiente_verificar',
     'guia_publicada_indeterminada',
     'guia_de_talles_dispar',
     'guia_de_talles_error',
     'sin_guia_de_talles_en_meli'
   )
 group by kind
 order by n desc;
