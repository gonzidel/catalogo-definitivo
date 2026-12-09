-- 385_product_meli_enabled.sql
--
-- Check "Habilitar en Mercado Libre" por producto.
-- Invariante de base: un producto con meli_enabled = true siempre cumple los requisitos.
-- El check del admin (/products) solo refleja esta regla; no es la única defensa.
--
-- Requisitos (NEGOCIO CONFIRMADO 2026-10-27), solo categoría Calzado:
--   tabla_de_talles     size_chart_id con tabla no archivada, con filas y todas con medida
--   peso                weight_kg > 0
--   medidas_paquete     width_cm, height_cm y length_cm > 0
--   material_capellada  capellada_material_id (383)
--   material_base       base_material_id (383)
--   altura_base         base_altura_id (383)
-- Otras categorías devuelven 'categoria_no_soportada' (Ropa y Otros no tienen aún
-- material ni altura definidos; se amplía cuando el negocio lo defina).
--
-- Depende de: 378 (size_charts), 381 (grants por columna), 383 (características).
-- El bloqueo solo se dispara al tocar columnas que afectan los requisitos, para no
-- interferir con otros flujos que actualizan products (publicación, estado, nombre).
-- Una tabla de talles archivada DESPUÉS de habilitar no bloquea nada: el publicador
-- debe volver a evaluar fn_product_meli_missing antes de enviar a Mercado Libre.
-- Estado: APLICADA en fyl-core el 2026-10-27 (autorización explícita). Probada en seco
-- antes (8 aserciones OK, rollback) y verificada después: 0 productos habilitados.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ------------------------------
-- 1) Columna
-- ------------------------------
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS meli_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.products.meli_enabled IS
  '385: producto habilitado para publicar en Mercado Libre. Solo puede ser true si fn_product_meli_missing_for(row) no devuelve faltantes.';

-- ------------------------------
-- 2) Requisitos (devuelve los códigos que faltan; vacío = completo)
-- ------------------------------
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

CREATE OR REPLACE FUNCTION public.fn_product_meli_missing(p_product_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_row public.products;
BEGIN
  SELECT * INTO v_row FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RETURN ARRAY['producto_inexistente'];
  END IF;
  RETURN public.fn_product_meli_missing_for(v_row);
END;
$fn$;

-- ------------------------------
-- 3) Bloqueo: no se puede dejar un producto habilitado e incompleto
-- ------------------------------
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

DROP TRIGGER IF EXISTS trg_products_meli_enabled_guard ON public.products;
CREATE TRIGGER trg_products_meli_enabled_guard
  BEFORE INSERT OR UPDATE OF meli_enabled, category, size_chart_id, weight_kg, width_cm,
    height_cm, length_cm, capellada_material_id, base_material_id, base_altura_id
  ON public.products
  FOR EACH ROW
  WHEN (NEW.meli_enabled)
  EXECUTE FUNCTION public.fn_products_meli_enabled_guard();

-- ------------------------------
-- 4) RPC para el admin: estado y faltantes de un producto
-- ------------------------------
CREATE OR REPLACE FUNCTION public.rpc_admin_product_meli_readiness(p_product_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid     uuid := auth.uid();
  v_enabled boolean;
  v_missing text[];
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = v_uid) THEN
    RAISE EXCEPTION 'MELI_FORBIDDEN: solo admins.' USING ERRCODE = '42501';
  END IF;

  SELECT p.meli_enabled INTO v_enabled FROM public.products p WHERE p.id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MELI_PRODUCT_NOT_FOUND: producto inexistente.' USING ERRCODE = 'P0002';
  END IF;

  v_missing := public.fn_product_meli_missing(p_product_id);
  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'enabled',    v_enabled,
    'ok',         coalesce(array_length(v_missing, 1), 0) = 0,
    'missing',    to_jsonb(v_missing)
  );
END;
$fn$;

-- ------------------------------
-- 5) Permisos
-- ------------------------------
REVOKE ALL ON FUNCTION public.fn_product_meli_missing_for(public.products) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_product_meli_missing(uuid)                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_products_meli_enabled_guard()             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_admin_product_meli_readiness(uuid)       FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_product_meli_missing(uuid)             TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_product_meli_readiness(uuid)    TO authenticated, service_role;

-- 381 dejó a authenticated con grants por columna: la nueva se otorga a mano.
-- RLS (products_admin_manage) ya limita la escritura a admins.
GRANT SELECT (meli_enabled), INSERT (meli_enabled), UPDATE (meli_enabled)
  ON public.products TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
