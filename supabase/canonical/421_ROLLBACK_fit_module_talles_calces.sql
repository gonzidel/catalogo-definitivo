-- 421_ROLLBACK_fit_module_talles_calces.sql
-- Revierte el módulo talles/calces de Fase 2.
-- No toca size_charts, meli_*, products ni foot_size_standard.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.rpc_admin_get_size_analysis(uuid);
DROP FUNCTION IF EXISTS public.rpc_admin_list_size_analyses(integer);
DROP FUNCTION IF EXISTS public.rpc_admin_save_size_analysis(jsonb);
DROP FUNCTION IF EXISTS public.rpc_admin_fit_catalog();
DROP FUNCTION IF EXISTS public.fn_fit_module_assert_permission(text);

DROP TABLE IF EXISTS public.size_analysis_events CASCADE;
DROP TABLE IF EXISTS public.size_analysis_measurements CASCADE;
DROP TABLE IF EXISTS public.size_analyses CASCADE;
DROP TABLE IF EXISTS public.fit_rule_profiles CASCADE;
DROP TABLE IF EXISTS public.fit_rule_sets CASCADE;
DROP TABLE IF EXISTS public.size_reference_rows CASCADE;
DROP TABLE IF EXISTS public.size_reference_sets CASCADE;
DROP TABLE IF EXISTS public.size_measurement_methods CASCADE;
DROP TABLE IF EXISTS public.size_families CASCADE;

COMMIT;
