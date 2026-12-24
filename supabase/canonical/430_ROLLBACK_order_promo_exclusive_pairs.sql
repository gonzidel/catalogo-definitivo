-- Rollback 430: vuelve fn_order_promo_discount a la fórmula 377
-- (promedio del sobrante y suma independiente por promotion_id).
-- No reescribe total_amount ya guardados.

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_order_promo_discount(p_order_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
  WITH promo_variants AS (
    SELECT DISTINCT pr.id AS promotion_id, pr.promo_type, pr.fixed_amount, pr.start_date, pr.end_date,
           pv.id AS variant_id
    FROM public.promotions pr
    JOIN public.promotion_items pi ON pi.promotion_id = pr.id
    JOIN public.product_variants pv
      ON pi.variant_id = pv.id
      OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
    WHERE pr.status = 'active'
  ),
  eligible AS (
    SELECT p.promotion_id, p.promo_type, p.fixed_amount,
           sum(oi.quantity)::numeric AS qty,
           sum(oi.quantity * oi.price_snapshot)::numeric AS list_price
    FROM public.order_items oi
    JOIN promo_variants p ON p.variant_id = oi.variant_id
    WHERE oi.order_id = p_order_id
      AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'expired', 'missing')
      AND coalesce(oi.price_snapshot, 0) > 0
      AND (oi.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
          BETWEEN p.start_date AND p.end_date
    GROUP BY p.promotion_id, p.promo_type, p.fixed_amount
  )
  SELECT coalesce(round(sum(
    CASE
      WHEN qty < 2 THEN 0
      WHEN promo_type = '2x1' THEN floor(qty / 2) * list_price / qty
      WHEN promo_type = '2xMonto' AND fixed_amount IS NOT NULL THEN
        list_price - (floor(qty / 2) * fixed_amount + (qty - floor(qty / 2) * 2) * list_price / qty)
      ELSE 0
    END
  ), 2), 0)
  FROM eligible;
$function$;

REVOKE EXECUTE ON FUNCTION public.fn_order_promo_discount(uuid) FROM PUBLIC, anon, authenticated;

COMMIT;
