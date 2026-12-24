-- Rollback 429: vuelve el total canónico a round(..., 2) de 377/423.
-- No toca total_amount ya guardados.

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_order_canonical_total(p_order_id uuid, p_notes text)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_products numeric;
BEGIN
  SELECT coalesce(sum(oi.quantity * coalesce(oi.price_snapshot, 0)), 0)
  INTO v_products
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'expired', 'missing');

  v_products := v_products - public.fn_order_promo_discount(p_order_id);

  RETURN greatest(0, round(v_products + public.fn_order_notes_extras_total(p_notes, v_products), 2));
END;
$function$;

COMMENT ON FUNCTION public.fn_order_canonical_total(uuid, text) IS
  NULL;

REVOKE EXECUTE ON FUNCTION public.fn_order_canonical_total(uuid, text) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.fn_order_floor_ten(numeric);

COMMIT;
