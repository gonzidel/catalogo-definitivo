-- Vuelve a las promos vigentes hoy (definición desplegada antes de 438, la de 430).
-- La función va con los finales de línea CRLF de producción: queda byte a byte igual.
-- Deja order_price_locks y sus filas (no se borran datos), pero las marca como
-- liberadas: sin los triggers quedarían viejas y al volver a aplicar 438
-- reaparecerían. No reescribe totales guardados: un pedido cuyo descuento venía de
-- una promo terminada vuelve a calcularse con las de hoy la próxima vez que cambie.
-- Para borrar la tabla: DROP TABLE public.order_price_locks;

BEGIN;

DO $guard$
BEGIN
  IF (SELECT md5(regexp_replace(prosrc, '\s+', '', 'g')) FROM pg_proc
      WHERE oid = 'public.fn_order_promo_discount(uuid)'::regprocedure) <> '514b73c73f7ead20ab992c54136bb425'
  THEN
    RAISE EXCEPTION 'rollback 438: fn_order_promo_discount ya no es la de 438; no la piso';
  END IF;
END;
$guard$;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_order_items_price_layers ON public.order_items;
DROP TRIGGER IF EXISTS trg_orders_a_price_lock ON public.orders;
DROP FUNCTION IF EXISTS public.trg_order_items_price_layers();
DROP FUNCTION IF EXISTS public.trg_orders_price_lock();
DROP FUNCTION IF EXISTS public.fn_order_price_layers_shrink(uuid);

CREATE OR REPLACE FUNCTION public.fn_order_promo_discount(p_order_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_ids uuid[];
  v_variants uuid[];
  v_remaining numeric[];
  v_prices numeric[];
  v_loaded date[];
  v_n integer;
  v_i integer;
  v_promo record;
  v_qty numeric;
  v_pairs integer;
  v_to_cover numeric;
  v_take numeric;
  v_covered numeric;
  v_promo_price numeric;
  v_discount numeric := 0;
  v_eligible boolean;
BEGIN
  SELECT
    array_agg(oi.id ORDER BY oi.created_at, oi.id),
    array_agg(oi.variant_id ORDER BY oi.created_at, oi.id),
    array_agg(oi.quantity::numeric ORDER BY oi.created_at, oi.id),
    array_agg(oi.price_snapshot::numeric ORDER BY oi.created_at, oi.id),
    array_agg((oi.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date ORDER BY oi.created_at, oi.id)
  INTO v_ids, v_variants, v_remaining, v_prices, v_loaded
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND oi.variant_id IS NOT NULL
    AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'expired', 'missing')
    AND coalesce(oi.price_snapshot, 0) > 0
    AND coalesce(oi.quantity, 0) > 0;

  IF v_ids IS NULL THEN
    RETURN 0;
  END IF;

  v_n := coalesce(array_length(v_ids, 1), 0);

  FOR v_promo IN
    SELECT pr.id, pr.promo_type, pr.fixed_amount, pr.start_date, pr.end_date
    FROM public.promotions pr
    WHERE pr.status = 'active'
      AND pr.promo_type IN ('2x1', '2xMonto')
      AND (pr.promo_type <> '2xMonto' OR coalesce(pr.fixed_amount, 0) > 0)
    ORDER BY pr.start_date, pr.id
  LOOP
    v_qty := 0;
    FOR v_i IN 1..v_n LOOP
      IF v_remaining[v_i] > 0
         AND v_loaded[v_i] BETWEEN v_promo.start_date AND v_promo.end_date
         AND EXISTS (
           SELECT 1
           FROM public.promotion_items pi
           JOIN public.product_variants pv
             ON pi.variant_id = pv.id
             OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
           WHERE pi.promotion_id = v_promo.id
             AND pv.id = v_variants[v_i]
         )
      THEN
        v_qty := v_qty + v_remaining[v_i];
      END IF;
    END LOOP;

    v_pairs := floor(v_qty / 2)::integer;
    IF v_pairs < 1 THEN
      CONTINUE;
    END IF;

    v_to_cover := v_pairs * 2;
    v_covered := 0;
    FOR v_i IN 1..v_n LOOP
      EXIT WHEN v_to_cover <= 0;
      IF v_remaining[v_i] <= 0
         OR v_loaded[v_i] < v_promo.start_date
         OR v_loaded[v_i] > v_promo.end_date
      THEN
        CONTINUE;
      END IF;

      SELECT EXISTS (
        SELECT 1
        FROM public.promotion_items pi
        JOIN public.product_variants pv
          ON pi.variant_id = pv.id
          OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
        WHERE pi.promotion_id = v_promo.id
          AND pv.id = v_variants[v_i]
      ) INTO v_eligible;

      IF NOT v_eligible THEN
        CONTINUE;
      END IF;

      v_take := least(v_remaining[v_i], v_to_cover);
      v_covered := v_covered + v_take * v_prices[v_i];
      v_remaining[v_i] := v_remaining[v_i] - v_take;
      v_to_cover := v_to_cover - v_take;
    END LOOP;

    IF v_to_cover > 0 THEN
      CONTINUE;
    END IF;

    IF v_promo.promo_type = '2x1' THEN
      v_promo_price := round(v_covered / 2);
    ELSE
      v_promo_price := round(v_pairs * v_promo.fixed_amount);
    END IF;

    v_discount := v_discount + greatest(0, v_covered - v_promo_price);
  END LOOP;

  RETURN greatest(0, round(v_discount, 2));
END;
$function$
;

DROP FUNCTION IF EXISTS public.rpc_order_promo_detail(uuid);
DROP FUNCTION IF EXISTS public.fn_order_promo_detail(uuid);
DROP FUNCTION IF EXISTS public.fn_promo_discount_units(jsonb, jsonb);
DROP FUNCTION IF EXISTS public.fn_order_price_units(uuid, jsonb);
DROP FUNCTION IF EXISTS public.fn_current_promo_rules();

UPDATE public.order_price_locks SET released_at = now() WHERE released_at IS NULL;

COMMIT;
