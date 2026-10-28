-- 390_meli_stock_state.sql
--
-- Estado deseado de cada ítem de Mercado Libre (un ítem = un color x un talle): cuánto stock mostrar
-- y si debe estar activo o pausado. Es la ÚNICA fuente de esa decisión; el job de sincronización
-- (a construir con la primera publicación) solo la compara con lo que hay en ML y corrige.
--
-- NEGOCIO CONFIRMADO 2026-10-27:
--   * Colchón de 1 par: cantidad en ML = max(vendible - 1, 0). Vendible = fn_sellable_qty (general + venta-publico).
--   * Productos fabricados por FyL (stock "infinito"): cantidad fija = on_demand_qty (15), sin depender del stock.
--     Por defecto es "a demanda" todo producto cuyo proveedor es FYL; products.meli_stock_mode ('real'|'on_demand')
--     lo anula producto por producto (NULL = automático).
--   * Si el producto se oculta o se desactiva (products.status <> 'active'), o la variante se desactiva
--     (product_variants.active = false), o se quita el check de Mercado Libre, el ítem debe quedar PAUSADO.
--   * Disponibilidad inmediata (MANUFACTURING_TIME = 0 días); corte de despacho a las 15:00.
-- Pausar, no cerrar: un ítem cerrado no se puede reactivar. Un ítem pausado por el vendedor en ML NO se
-- reactiva solo aunque haya stock: el job debe reactivar explícitamente los que pausó él mismo.
-- La cantidad 0 hace que ML pause el ítem solo (out_of_stock) y lo reactive al reponer (doc oficial).
-- Estado: aplicada a fyl-core el 2026-10-27 (solo funciones y una tabla de ajustes; no cambia nada existente).

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.meli_settings (
  id                 boolean PRIMARY KEY DEFAULT true CHECK (id),
  stock_buffer       integer NOT NULL DEFAULT 1  CHECK (stock_buffer >= 0),
  on_demand_qty      integer NOT NULL DEFAULT 15 CHECK (on_demand_qty >= 0),
  manufacturing_days integer NOT NULL DEFAULT 0  CHECK (manufacturing_days BETWEEN 0 AND 90),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.meli_settings IS
  '390: ajustes únicos de Mercado Libre: colchón de stock, cantidad fija de productos a demanda y días de fabricación.';
INSERT INTO public.meli_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE public.meli_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meli_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.meli_settings TO service_role;

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS meli_stock_mode text;
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_meli_stock_mode_check;
ALTER TABLE public.products ADD CONSTRAINT products_meli_stock_mode_check
  CHECK (meli_stock_mode IS NULL OR meli_stock_mode IN ('real', 'on_demand'));
COMMENT ON COLUMN public.products.meli_stock_mode IS
  '390: real = stock real menos colchón; on_demand = cantidad fija (fabricado por FyL); NULL = automático (proveedor FYL = on_demand).';

-- search_path con public: fn_sellable_qty (SECURITY INVOKER) no fija el suyo y necesita resolver nombres.
CREATE OR REPLACE FUNCTION public.fn_meli_stock_mode(p_product_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public', 'pg_catalog'
AS $fn$
  SELECT COALESCE(p.meli_stock_mode,
                  CASE WHEN lower(btrim(coalesce(s.name, ''))) = 'fyl' THEN 'on_demand' ELSE 'real' END)
    FROM public.products p
    LEFT JOIN public.suppliers s ON s.id = p.supplier_id
   WHERE p.id = p_product_id;
$fn$;

CREATE OR REPLACE FUNCTION public.fn_meli_desired_state(p_variant_id uuid, p_size text)
RETURNS TABLE (status text, quantity integer, reason text, stock_mode text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = 'public', 'pg_catalog'
AS $fn$
DECLARE
  v_p      record;
  v_set    record;
  v_mode   text;
  v_qty    integer;
  v_reason text;
BEGIN
  SELECT p.id AS product_id, p.status AS pstatus, p.meli_enabled, v.active AS vactive
    INTO v_p
    FROM public.product_variants v
    JOIN public.products p ON p.id = v.product_id
   WHERE v.id = p_variant_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'paused'::text, 0, 'variante_inexistente'::text, NULL::text;
    RETURN;
  END IF;

  SELECT s.stock_buffer, s.on_demand_qty INTO v_set FROM public.meli_settings s WHERE s.id;
  v_mode := public.fn_meli_stock_mode(v_p.product_id);

  IF v_mode = 'on_demand' THEN
    v_qty := v_set.on_demand_qty;
  ELSE
    v_qty := greatest(coalesce(public.fn_sellable_qty(p_variant_id, p_size), 0) - v_set.stock_buffer, 0);
  END IF;

  v_reason := CASE
    WHEN NOT coalesce(v_p.meli_enabled, false)       THEN 'meli_desactivado'
    WHEN v_p.pstatus IS DISTINCT FROM 'active'       THEN 'producto_oculto'
    WHEN NOT coalesce(v_p.vactive, true)             THEN 'variante_inactiva'
    WHEN v_qty <= 0                                  THEN 'sin_stock'
    ELSE NULL
  END;

  RETURN QUERY SELECT CASE WHEN v_reason IS NULL THEN 'active' ELSE 'paused' END, v_qty, v_reason, v_mode;
END;
$fn$;

REVOKE ALL ON FUNCTION public.fn_meli_stock_mode(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_meli_desired_state(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_meli_stock_mode(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_meli_desired_state(uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
