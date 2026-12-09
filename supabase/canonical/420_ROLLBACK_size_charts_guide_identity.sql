-- ROLLBACK 420: identidad de guías ML.
-- Requiere autorización explícita en producción.
--
-- IMPORTANTE: antes de DROP COLUMN se archiva la identidad en
-- public._fyl_archive_420_guide_identity para no perder trazabilidad de guías
-- creadas/clasificadas tras aplicar 420.
--
-- Este rollback:
--  1) archiva filas con datos 420
--  2) elimina triggers/índices/funciones/columnas 420
--  3) NO reescribe automáticamente rpc_admin_save_size_chart a la firma 378:
--     hay que reaplicar a mano el CREATE de 378 (save) + 402 (allowance/foot_reference)
--     + 396 (fn_meli_onboard_next) si se necesita el admin/Edge viejos.
--  4) El tratamiento de multi-hash misma version está en POST-ROLLBACK (paso 1–2).

begin;

create table if not exists public._fyl_archive_420_guide_identity (
  archived_at timestamptz not null default now(),
  source text not null, -- 'size_charts' | 'meli_size_charts' | 'meli_listings'
  source_id uuid not null,
  payload jsonb not null
);

comment on table public._fyl_archive_420_guide_identity is
  'Archivo de rollback 420: conserva hashes/revisiones/links antes de dropear columnas.';

insert into public._fyl_archive_420_guide_identity (source, source_id, payload)
select 'size_charts', c.id, jsonb_build_object(
  'table_content_hash', c.table_content_hash,
  'guide_content_hash', c.guide_content_hash,
  'ml_revision', c.ml_revision,
  'algorithm_id', c.algorithm_id,
  'version', c.version,
  'foot_allowance_cm', c.foot_allowance_cm
)
from public.size_charts c
where c.table_content_hash is not null
   or c.guide_content_hash is not null
   or c.ml_revision is not null;

insert into public._fyl_archive_420_guide_identity (source, source_id, payload)
select 'meli_size_charts', m.id, jsonb_build_object(
  'guide_content_hash', m.guide_content_hash,
  'table_content_hash', m.table_content_hash,
  'ml_revision', m.ml_revision,
  'algorithm_id', m.algorithm_id,
  'reference_fingerprint', m.reference_fingerprint,
  'effective_allowance_cm', m.effective_allowance_cm,
  'payload_fingerprint', m.payload_fingerprint,
  'hash_status', m.hash_status,
  'size_chart_id', m.size_chart_id,
  'size_chart_version', m.size_chart_version,
  'ml_chart_id', m.ml_chart_id,
  'status', m.status,
  'gender', m.gender,
  'brand', m.brand,
  'domain_id', m.domain_id
)
from public.meli_size_charts m
where m.guide_content_hash is not null
   or m.hash_status is not null
   or m.payload_fingerprint is not null
   or m.ml_revision is not null;

insert into public._fyl_archive_420_guide_identity (source, source_id, payload)
select 'meli_listings', l.id, jsonb_build_object(
  'meli_size_chart_id', l.meli_size_chart_id,
  'ml_item_id', l.ml_item_id,
  'status', l.status,
  'variant_id', l.variant_id,
  'size', l.size
)
from public.meli_listings l
where l.meli_size_chart_id is not null;

-- Triggers / helpers de auto-refresh
drop trigger if exists trg_foot_size_standard_refresh_hashes on public.foot_size_standard;
drop trigger if exists trg_meli_settings_refresh_hashes on public.meli_settings;
drop function if exists public.tg_foot_size_standard_refresh_hashes();
drop function if exists public.tg_meli_settings_refresh_hashes();
drop function if exists public.fn_size_charts_refresh_all_hashes();
drop function if exists public.fn_size_charts_refresh_hashes_using_global_allowance();
drop function if exists public.fn_meli_guide_publish_paused();

drop function if exists public.rpc_admin_size_chart_ml_impact(uuid);
drop function if exists public.fn_size_chart_refresh_hashes(uuid);
drop function if exists public.fn_size_chart_table_content_canonical(uuid);
drop function if exists public.fn_foot_standard_fingerprint();
drop function if exists public.fn_size_key(text);

-- Quitar la firma 420 del save (con p_allowance). Luego reaplicar 378 manualmente.
drop function if exists public.rpc_admin_save_size_chart(uuid, integer, text, text, text, jsonb, numeric);

drop index if exists public.ux_meli_size_charts_guide_reuse;
drop index if exists public.ux_meli_size_charts_guide_pending;
drop index if exists public.ux_meli_size_charts_legacy_version;
drop index if exists public.ix_meli_listings_meli_size_chart_id;

alter table public.meli_listings drop column if exists meli_size_chart_id;

alter table public.meli_size_charts
  drop column if exists guide_content_hash,
  drop column if exists table_content_hash,
  drop column if exists ml_revision,
  drop column if exists algorithm_id,
  drop column if exists reference_fingerprint,
  drop column if exists effective_allowance_cm,
  drop column if exists payload_fingerprint,
  drop column if exists hash_status;

alter table public.size_charts
  drop column if exists table_content_hash,
  drop column if exists guide_content_hash,
  drop column if exists ml_revision,
  drop column if exists algorithm_id;

alter table public.meli_settings
  drop column if exists pause_guide_and_publish;

notify pgrst, 'reload schema';

commit;

-- =============================================================================
-- POST-ROLLBACK MANUAL (obligatorio)
-- =============================================================================
--
-- 1) Detectar multi-hash / duplicados que impedirían restaurar domain_uniq 398:
--
-- select size_chart_id, size_chart_version, gender, brand, domain_id,
--        count(*) as n, array_agg(id) as ids, array_agg(ml_chart_id) as ml_ids
--   from public.meli_size_charts
--  group by 1,2,3,4,5
-- having count(*) > 1;
--
-- 2) Consolidar ANTES de recrear la unique 398. Política sugerida (revisar caso a caso):
--    - Conservar la fila con status='created' y ml_chart_id referenciado por más listings
--      (vía archivo _fyl_archive_420_guide_identity source=meli_listings, o ml_response SIZE_GRID_ID).
--    - Marcar las demás como status='error' con error='rollback_420_duplicate_version' O
--      archivarlas y DELETE solo si ningún listing las usa.
--    - NO borrar en ML las guías huérfanas desde este rollback (quedan en el archivo).
--
-- 3) Restaurar unicidad 398 solo cuando el SELECT del paso 1 devuelva 0 filas.
--    En fyl-core el nombre real observado es:
--      meli_size_charts_chart_version_gender_brand_domain_key
--    (meli_size_charts_domain_uniq es el nombre del script 398; puede no existir).
--
-- alter table public.meli_size_charts
--   drop constraint if exists meli_size_charts_domain_uniq;
-- alter table public.meli_size_charts
--   drop constraint if exists meli_size_charts_chart_version_gender_brand_domain_key;
-- alter table public.meli_size_charts
--   add constraint meli_size_charts_chart_version_gender_brand_domain_key
--   unique (size_chart_id, size_chart_version, gender, brand, domain_id);
--
-- 4) Reaplicar CREATE rpc_admin_save_size_chart de 378_size_charts.sql (firma sin p_allowance)
-- 5) Reaplicar rpc_admin_set_size_chart_allowance + rpc_admin_foot_reference de 402
-- 6) Reaplicar fn_meli_onboard_next + rpc_meli_onboard_trigger + rpc_meli_publish_trigger de 396
--    (triggers sin chequeo de pausa 420)
-- 7) GRANT EXECUTE coherentes
-- 8) meli-sync (392) no se toca; verificar cron active
-- 9) notify pgrst, 'reload schema'
--
-- La tabla _fyl_archive_420_guide_identity se conserva a propósito (trazabilidad).
--
-- Resolver issues abiertos de guía si se vuelve a Edge pre-420:
-- update public.meli_onboard_issues
--    set resolved_at = now()
--  where resolved_at is null
--    and kind in (
--      'guia_historica_pendiente_verificar',
--      'guia_publicada_indeterminada',
--      'guia_de_talles_dispar'
--    );
