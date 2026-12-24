-- 429: el total del pedido queda en pesos enteros, siempre hacia abajo a la decena.
--
-- NEGOCIO CONFIRMADO (2026-12-24): en /orders el total no lleva decimales ni pesos sueltos.
-- 48857 → 48850. 86642.86 → 86640. Un total que ya es múltiplo de 10 no cambia.
--
-- El trigger trg_orders_total_exclude_missing ya escribe fn_order_canonical_total
-- en active/closing_soon/closed/sent. Esta migración solo cambia esa función.
-- No reescribe pedidos existentes: el total guardado cambia en la próxima escritura
-- que dispare el trigger. APLICADA en fyl-core el 2026-12-24. No volver a aplicar.
-- Rollback: 429_ROLLBACK_order_total_floor_ten.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_order_floor_ten(p_amount numeric)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN coalesce(p_amount, 0) <= 0 THEN 0
    ELSE floor(p_amount / 10) * 10
  END;
$function$;

COMMENT ON FUNCTION public.fn_order_floor_ten(numeric) IS
  'canonical:429 — total de pedido en pesos, siempre hacia abajo a la decena. 48857 → 48850.';

REVOKE ALL ON FUNCTION public.fn_order_floor_ten(numeric) FROM PUBLIC, anon, authenticated;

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

  RETURN public.fn_order_floor_ten(
    v_products + public.fn_order_notes_extras_total(p_notes, v_products)
  );
END;
$function$;

COMMENT ON FUNCTION public.fn_order_canonical_total(uuid, text) IS
  'canonical:429 — productos cobrables − promos 2x + extras de notes, redondeado hacia abajo a la decena.';

REVOKE EXECUTE ON FUNCTION public.fn_order_canonical_total(uuid, text) FROM PUBLIC, anon, authenticated;

COMMIT;
