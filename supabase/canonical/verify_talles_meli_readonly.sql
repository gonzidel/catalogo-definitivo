-- verify_talles_meli_readonly.sql
-- Fase 0: SOLO LECTURA. Ejecutar manualmente en el SQL Editor de fyl-core.
-- No contiene INSERT/UPDATE/DELETE/DDL. No ejecutar desde agentes sin revisión humana.
-- Objetivo: confirmar estado real de migraciones 378/389/398/400/401/402 y objetos ML.

-- 1) Columnas de size_charts (¿existe foot_allowance_cm de 402? ¿ml_revision aún no?)
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'size_charts'
 order by ordinal_position;

-- 2) Columnas de size_chart_rows
select column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'size_chart_rows'
 order by ordinal_position;

-- 3) Columnas de meli_size_charts (clave de dominio 398, size_map/foot_rows/allowance 402)
select column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'meli_size_charts'
 order by ordinal_position;

-- 4) products.size_chart_id / meli_*
select column_name, data_type
  from information_schema.columns
 where table_schema = 'public' and table_name = 'products'
   and column_name in (
     'size_chart_id', 'meli_enabled', 'meli_brand', 'meli_genero', 'meli_category_id'
   )
 order by column_name;

-- 5) meli_listings (¿meli_size_chart_id todavía no?)
select column_name, data_type
  from information_schema.columns
 where table_schema = 'public' and table_name = 'meli_listings'
 order by ordinal_position;

-- 6) Funciones RPC / internas relevantes
select n.nspname as schema, p.proname as name,
       pg_get_function_identity_arguments(p.oid) as args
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
     'fn_product_meli_missing_for',
     'fn_meli_onboard_next',
     'fn_meli_desired_state'
   )
 order by p.proname;

-- 7) Triggers sobre products / size_charts
select event_object_table as table, trigger_name, action_timing, event_manipulation
  from information_schema.triggers
 where event_object_schema = 'public'
   and event_object_table in ('products', 'size_charts', 'size_chart_rows', 'meli_listings')
 order by event_object_table, trigger_name;

-- 8) Grants de tablas sensibles (anon/authenticated no deberían tener ALL)
select grantee, table_name, privilege_type
  from information_schema.role_table_grants
 where table_schema = 'public'
   and table_name in (
     'size_charts', 'size_chart_rows', 'meli_size_charts', 'meli_listings',
     'foot_size_standard', 'meli_settings', 'meli_oauth_tokens'
   )
   and grantee in ('anon', 'authenticated', 'service_role', 'postgres')
 order by table_name, grantee, privilege_type;

-- 9) Crons meli-*
select jobid, jobname, schedule, command, active
  from cron.job
 where jobname ilike '%meli%'
    or command ilike '%meli%'
 order by jobname;

-- 10) meli_settings
select * from public.meli_settings;

-- 11) Conteos
select 'size_charts' as entity, count(*) as n from public.size_charts
union all select 'size_charts_archived', count(*) from public.size_charts where archived_at is not null
union all select 'size_chart_rows', count(*) from public.size_chart_rows
union all select 'meli_size_charts', count(*) from public.meli_size_charts
union all select 'meli_size_charts_pending', count(*) from public.meli_size_charts where status = 'pending'
union all select 'meli_listings', count(*) from public.meli_listings
union all select 'meli_listings_published', count(*) from public.meli_listings where status = 'published'
union all select 'products_with_size_chart', count(*) from public.products where size_chart_id is not null
union all select 'products_meli_enabled', count(*) from public.products where meli_enabled is true
union all select 'foot_size_standard', count(*) from public.foot_size_standard
order by entity;

-- 12) foot_size_standard (valores reales vs semilla 400/401)
select size, foot_cm, note
  from public.foot_size_standard
 order by size;

-- 13) Guías ML: versiones vs tablas (síntoma F-2)
select m.size_chart_id, m.size_chart_version, m.gender, m.brand, m.domain_id, m.status,
       m.ml_chart_id, c.version as current_chart_version, c.name, c.archived_at
  from public.meli_size_charts m
  left join public.size_charts c on c.id = m.size_chart_id
 order by m.created_at desc nulls last
 limit 50;

-- 14) Tablas cuya version actual no coincide con ninguna guía ML activa (potencial F-2)
select c.id, c.name, c.version, c.archived_at,
       (select count(*) from public.meli_size_charts m
         where m.size_chart_id = c.id and m.size_chart_version = c.version) as guides_at_current_version,
       (select count(*) from public.meli_size_charts m where m.size_chart_id = c.id) as guides_total,
       (select count(*) from public.products p where p.size_chart_id = c.id) as products_using
  from public.size_charts c
 order by products_using desc, c.name
 limit 100;

-- 15) Auditoría 4.5: ítems con guía ML fija conocida (manuales / legado)
select ml_chart_id, count(*) as n
  from public.meli_size_charts
 where ml_chart_id is not null
 group by ml_chart_id
 order by n desc
 limit 30;
