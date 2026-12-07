-- 422_ROLLBACK_fit_module_product_assignments.sql
-- Revierte Fases 4–5 (asignaciones / labels). No toca 421 ni size_charts ML.
-- Solo con autorización explícita.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.rpc_admin_preview_commercial_curve(jsonb);
DROP FUNCTION IF EXISTS public.rpc_admin_fit_ml_preflight(uuid);
DROP FUNCTION IF EXISTS public.rpc_admin_clear_product_fit(uuid, text);
DROP FUNCTION IF EXISTS public.rpc_admin_save_product_fit_bundle(jsonb);
DROP FUNCTION IF EXISTS public.rpc_admin_save_fit_reusable_config(jsonb);
DROP FUNCTION IF EXISTS public.rpc_admin_list_fit_reusable_configs();
DROP FUNCTION IF EXISTS public.rpc_admin_get_size_equivalences(uuid[]);
DROP FUNCTION IF EXISTS public.rpc_admin_bulk_assign_product_fit(jsonb);
DROP FUNCTION IF EXISTS public.rpc_admin_preview_bulk_fit_assign(jsonb);
DROP FUNCTION IF EXISTS public.rpc_admin_assign_product_fit(jsonb);
DROP FUNCTION IF EXISTS public.fn_fit_assign_one_product(uuid, jsonb, boolean, uuid);
DROP FUNCTION IF EXISTS public.rpc_admin_save_product_size_labels(jsonb);
DROP FUNCTION IF EXISTS public.rpc_admin_get_product_fit(uuid);
DROP FUNCTION IF EXISTS public.rpc_admin_search_products_for_fit(text, integer);
DROP FUNCTION IF EXISTS public.fn_fit_shift_size_label(text, integer);

-- Restaurar fn_fit_module_assert_permission de 421 (misma firma; se re-crea idéntica)
CREATE OR REPLACE FUNCTION public.fn_fit_module_assert_permission(p_action text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT coalesce(public.has_permission(v_uid, 'products', p_action), false) THEN
    RAISE EXCEPTION 'FIT_MODULE_FORBIDDEN: no tenés permiso para % el módulo de talles/calces.',
      CASE p_action WHEN 'view' THEN 'ver' WHEN 'edit' THEN 'editar' ELSE 'usar' END
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_fit_module_assert_permission(text) FROM PUBLIC, anon, authenticated, service_role;

DROP TABLE IF EXISTS public.size_analysis_charts;
DROP TABLE IF EXISTS public.product_size_labels;
DROP TABLE IF EXISTS public.product_fit_assignment_events;
DROP TABLE IF EXISTS public.product_fit_assignments;
DROP TABLE IF EXISTS public.fit_reusable_configs;

COMMIT;
