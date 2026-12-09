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

-- Restaurar permisos FYL a la versión 421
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

-- Restaurar guard ML pre-422 (385) ANTES de dropear blockers FYL
CREATE OR REPLACE FUNCTION public.fn_product_meli_missing_for(p public.products)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_missing  text[] := ARRAY[]::text[];
  v_chart_ok boolean := false;
BEGIN
  IF p.category IS DISTINCT FROM 'Calzado' THEN
    RETURN ARRAY['categoria_no_soportada'];
  END IF;

  IF p.size_chart_id IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM public.size_charts c
                    WHERE c.id = p.size_chart_id AND c.archived_at IS NULL)
       AND EXISTS (SELECT 1 FROM public.size_chart_rows r
                    WHERE r.size_chart_id = p.size_chart_id)
       AND NOT EXISTS (SELECT 1 FROM public.size_chart_rows r
                        WHERE r.size_chart_id = p.size_chart_id AND r.measure_cm IS NULL)
      INTO v_chart_ok;
  END IF;
  IF NOT v_chart_ok THEN
    v_missing := array_append(v_missing, 'tabla_de_talles'::text);
  END IF;

  IF p.weight_kg IS NULL OR p.weight_kg <= 0 THEN
    v_missing := array_append(v_missing, 'peso'::text);
  END IF;

  IF p.width_cm  IS NULL OR p.width_cm  <= 0
  OR p.height_cm IS NULL OR p.height_cm <= 0
  OR p.length_cm IS NULL OR p.length_cm <= 0 THEN
    v_missing := array_append(v_missing, 'medidas_paquete'::text);
  END IF;

  IF p.capellada_material_id IS NULL THEN
    v_missing := array_append(v_missing, 'material_capellada'::text);
  END IF;
  IF p.base_material_id IS NULL THEN
    v_missing := array_append(v_missing, 'material_base'::text);
  END IF;
  IF p.base_altura_id IS NULL THEN
    v_missing := array_append(v_missing, 'altura_base'::text);
  END IF;

  RETURN v_missing;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.fn_products_meli_enabled_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_missing text[];
BEGIN
  IF NOT NEW.meli_enabled THEN
    RETURN NEW;
  END IF;

  v_missing := public.fn_product_meli_missing_for(NEW);
  IF coalesce(array_length(v_missing, 1), 0) > 0 THEN
    RAISE EXCEPTION 'MELI_REQUIREMENTS_MISSING: %', array_to_string(v_missing, ',')
      USING ERRCODE = 'P0001',
            HINT = 'No se puede habilitar en Mercado Libre: faltan requisitos.';
  END IF;

  RETURN NEW;
END;
$fn$;

DROP FUNCTION IF EXISTS public.fn_fit_meli_blockers_for_product(uuid);

DROP TABLE IF EXISTS public.size_analysis_charts;
DROP TABLE IF EXISTS public.product_size_labels;
DROP TABLE IF EXISTS public.product_fit_assignment_events;
DROP TABLE IF EXISTS public.product_fit_assignments;
DROP TABLE IF EXISTS public.fit_reusable_configs;

COMMIT;
