-- 387_ROLLBACK_product_meli_gender_brand.sql
-- Revierte 387: vuelve a la regla de 385 (sin 'genero') y quita las columnas (se pierden los datos).
-- Si hay productos con meli_enabled = true que dependían del género, siguen válidos: 385 no lo exige.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_products_meli_enabled_guard ON public.products;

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

CREATE TRIGGER trg_products_meli_enabled_guard
  BEFORE INSERT OR UPDATE OF meli_enabled, category, size_chart_id, weight_kg, width_cm,
    height_cm, length_cm, capellada_material_id, base_material_id, base_altura_id
  ON public.products
  FOR EACH ROW
  WHEN (NEW.meli_enabled)
  EXECUTE FUNCTION public.fn_products_meli_enabled_guard();

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_meli_gender_check;
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_meli_brand_check;
ALTER TABLE public.products DROP COLUMN IF EXISTS meli_gender, DROP COLUMN IF EXISTS meli_brand;

NOTIFY pgrst, 'reload schema';

COMMIT;
