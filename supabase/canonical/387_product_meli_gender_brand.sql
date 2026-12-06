-- 387_product_meli_gender_brand.sql
--
-- Dos datos de Mercado Libre por producto, cargados en /productos:
--   meli_gender  género: mujer | hombre | ninas | ninos  (OBLIGATORIO para habilitar)
--   meli_brand   marca visible en ML; NULL = se publica como "FYL"  (opcional)
-- NEGOCIO CONFIRMADO 2026-10-27: algunos zapatos no tienen marca y se publican como "FYL"
-- ("Genérica" se descartó: posiciona peor); los que llevan marca (a veces el nombre del
-- proveedor) se cargan a mano. La marca por defecto vive en el código del publicador
-- (constante DEFAULT_MELI_BRAND = 'FYL'); en la base NULL significa "usar la por defecto".
--
-- Amplía la regla de 385: se agregan los requisitos 'genero' y 'sku_talles' (todos los talles con
-- SKU, para poder rastrear una venta de ML hasta el par exacto) a fn_product_meli_missing_for y la
-- columna al trigger. Un cambio posterior de SKUs no re-dispara el trigger: el publicador debe
-- volver a evaluar fn_product_meli_missing antes de enviar. La marca NO es requisito (vacío = FYL).
-- ML acepta ninas y ninos como valores distintos (GENDER: Mujer, Hombre, Niñas, Niños, ...).
-- RIESGO ACEPTADO "por ahora": ML puede observar una marca que no figura en la etiqueta o fotos del
-- producto. Si ocurre, cambiar el valor por defecto o cargar la marca real del producto.
-- Depende de: 385. Estado: APLICADA en fyl-core el 2026-10-27 (autorización explícita), tras prueba
-- en seco (7 aserciones OK, rollback). Admin publicado en Firebase el mismo día.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ------------------------------
-- 1) Columnas
-- ------------------------------
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS meli_gender text,
  ADD COLUMN IF NOT EXISTS meli_brand  text;

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_meli_gender_check;
ALTER TABLE public.products
  ADD CONSTRAINT products_meli_gender_check
  CHECK (meli_gender IS NULL OR meli_gender IN ('mujer', 'hombre', 'ninas', 'ninos'));

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_meli_brand_check;
ALTER TABLE public.products
  ADD CONSTRAINT products_meli_brand_check
  CHECK (meli_brand IS NULL OR (char_length(meli_brand) BETWEEN 1 AND 255 AND meli_brand = btrim(meli_brand)));

COMMENT ON COLUMN public.products.meli_gender IS
  '387: género para Mercado Libre (mujer|hombre|ninas|ninos). Requisito para meli_enabled.';
COMMENT ON COLUMN public.products.meli_brand IS
  '387: marca visible en Mercado Libre. NULL = usar la marca por defecto (FYL, por ahora).';

-- ------------------------------
-- 2) Requisitos: se suma el género (mismo orden que 385 + 'genero' al final)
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

  IF p.meli_gender IS NULL THEN
    v_missing := array_append(v_missing, 'genero'::text);
  END IF;

  -- Cada talle se identifica en ML por su SKU completo (SELLER_SKU, ej. FYL-363-NEG-38): sin SKU
  -- una venta no se puede rastrear. Exige al menos un talle y que ninguno tenga el SKU vacío.
  IF NOT EXISTS (SELECT 1 FROM public.product_variants v
                   JOIN public.variant_sizes vs ON vs.variant_id = v.id
                  WHERE v.product_id = p.id)
     OR EXISTS (SELECT 1 FROM public.product_variants v
                  JOIN public.variant_sizes vs ON vs.variant_id = v.id
                 WHERE v.product_id = p.id AND (vs.sku IS NULL OR btrim(vs.sku) = '')) THEN
    v_missing := array_append(v_missing, 'sku_talles'::text);
  END IF;

  RETURN v_missing;
END;
$fn$;

-- ------------------------------
-- 3) Trigger: también reacciona al cambio de género
-- ------------------------------
DROP TRIGGER IF EXISTS trg_products_meli_enabled_guard ON public.products;
CREATE TRIGGER trg_products_meli_enabled_guard
  BEFORE INSERT OR UPDATE OF meli_enabled, category, size_chart_id, weight_kg, width_cm,
    height_cm, length_cm, capellada_material_id, base_material_id, base_altura_id, meli_gender
  ON public.products
  FOR EACH ROW
  WHEN (NEW.meli_enabled)
  EXECUTE FUNCTION public.fn_products_meli_enabled_guard();

-- ------------------------------
-- 4) Permisos por columna (381 dejó authenticated con grants por columna)
-- ------------------------------
GRANT SELECT (meli_gender, meli_brand), INSERT (meli_gender, meli_brand), UPDATE (meli_gender, meli_brand)
  ON public.products TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
