-- ROLLBACK 420: identidad de guías ML.
-- ADVERTENCIA: elimina columnas y vuelve el save a la firma de 378 (sin p_allowance).
-- No tocar si ya hay código Edge/admin que depende de guide_content_hash / p_allowance.
-- Requiere autorización explícita en producción.

drop function if exists public.rpc_admin_size_chart_ml_impact(uuid);
drop function if exists public.fn_size_chart_refresh_hashes(uuid);
drop function if exists public.fn_size_chart_table_content_canonical(uuid);
drop function if exists public.fn_foot_standard_fingerprint();
drop function if exists public.fn_size_key(text);

drop function if exists public.rpc_admin_save_size_chart(uuid, integer, text, text, text, jsonb, numeric);

-- Restaurar save 378: re-aplicar a mano el bloque CREATE de 378_size_charts.sql
-- (rpc_admin_save_size_chart sin p_allowance) y allowance/archived de 402/378.
-- Este rollback solo limpia objetos 420; no reescribe automáticamente los RPC previos
-- para evitar sobrescribir hotfixes. Tras dropear, volver a correr:
--   378 (solo la función save), 402 (allowance + foot_reference), 396 (fn_meli_onboard_next).

drop index if exists public.ux_meli_size_charts_guide_reuse;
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

notify pgrst, 'reload schema';
