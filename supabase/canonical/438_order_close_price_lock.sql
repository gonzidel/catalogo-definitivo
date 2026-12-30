-- 438_order_close_price_lock.sql
--
-- NEGOCIO CONFIRMADO (30/12/2026): en un pedido cerrado sin pagar queda fijo el
-- precio del cierre. Si cambian los productos se recalcula, con las promos que
-- regían al cierre. Reabrir el pedido libera lo fijado.
--
-- Se guardan las REGLAS de las promos (tipo, monto, vigencia e ítems), no el
-- monto del descuento: así un cambio de productos se recalcula igual que al
-- cerrar, aunque la promo después se desactive o se edite.
--
-- No escribe pedidos ni total_amount. Los cerrados que ya existen se fijan
-- aparte, pedido por pedido (ver docs/FYL-Obsidian/91).
--
-- Rollback: 438_ROLLBACK_order_close_price_lock.sql

BEGIN;

-- No pisar cambios ajenos: parte de la definición desplegada verificada el
-- 2026-12-30 12:22 ART. Si alguien la cambió después, aborta sin tocar nada.
DO $guard$
BEGIN
  IF (SELECT md5(regexp_replace(prosrc, '\s+', '', 'g')) FROM pg_proc
      WHERE oid = 'public.fn_order_promo_discount(uuid)'::regprocedure)
     NOT IN ('85e1b2b4dea7e32ca2acda13ff002c09', 'c860de7f02f1dcbec124a7084b8c3e4f')
  THEN
    RAISE EXCEPTION '438: fn_order_promo_discount cambió en la base; comparar con pg_get_functiondef antes de aplicar';
  END IF;
END;
$guard$;

CREATE TABLE IF NOT EXISTS public.order_price_locks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  locked_at timestamptz NOT NULL DEFAULT now(),
  promo_rules jsonb NOT NULL,
  total_at_lock numeric NOT NULL,
  source text NOT NULL DEFAULT 'close',
  released_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS order_price_locks_vigente_idx
  ON public.order_price_locks (order_id)
  WHERE released_at IS NULL;

ALTER TABLE public.order_price_locks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS order_price_locks_admin_select ON public.order_price_locks;
CREATE POLICY order_price_locks_admin_select ON public.order_price_locks
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()));

-- Solo la escriben las funciones SECURITY DEFINER de abajo (y service_role).
REVOKE ALL ON public.order_price_locks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.order_price_locks TO authenticated;
GRANT ALL ON public.order_price_locks TO service_role;

CREATE OR REPLACE FUNCTION public.fn_current_promo_rules()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', pr.id,
        'promo_type', pr.promo_type,
        'fixed_amount', pr.fixed_amount,
        'start_date', pr.start_date,
        'end_date', pr.end_date,
        'items', coalesce(
          (SELECT jsonb_agg(jsonb_build_object('variant_id', pi.variant_id, 'product_id', pi.product_id))
             FROM public.promotion_items pi
            WHERE pi.promotion_id = pr.id),
          '[]'::jsonb
        )
      )
      ORDER BY pr.start_date, pr.id
    ),
    '[]'::jsonb
  )
  FROM public.promotions pr
  WHERE pr.status = 'active'
    AND pr.promo_type IN ('2x1', '2xMonto')
    AND (pr.promo_type <> '2xMonto' OR coalesce(pr.fixed_amount, 0) > 0);
$$;

REVOKE ALL ON FUNCTION public.fn_current_promo_rules() FROM PUBLIC, anon, authenticated;

-- Mismo algoritmo que la 430; cambian de dónde salen las promos y, con precio
-- fijado, la fecha de lo cargado después del cierre (cuenta como del día del
-- cierre: valen las promos que regían entonces).
CREATE OR REPLACE FUNCTION public.fn_order_promo_discount(p_order_id uuid)
RETURNS numeric
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_rules jsonb;
  v_as_of date;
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
  SELECT l.promo_rules, (l.locked_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
  INTO v_rules, v_as_of
  FROM public.order_price_locks l
  WHERE l.order_id = p_order_id AND l.released_at IS NULL;

  IF NOT FOUND THEN
    v_rules := public.fn_current_promo_rules();
  END IF;

  SELECT
    array_agg(oi.id ORDER BY oi.created_at, oi.id),
    array_agg(oi.variant_id ORDER BY oi.created_at, oi.id),
    array_agg(oi.quantity::numeric ORDER BY oi.created_at, oi.id),
    array_agg(oi.price_snapshot::numeric ORDER BY oi.created_at, oi.id),
    -- least() ignora el NULL de un pedido sin precio fijado.
    array_agg(least((oi.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, v_as_of) ORDER BY oi.created_at, oi.id)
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
    SELECT r.id, r.promo_type, r.fixed_amount, r.start_date, r.end_date, r.items
    FROM jsonb_to_recordset(v_rules)
      AS r(id uuid, promo_type text, fixed_amount numeric, start_date date, end_date date, items jsonb)
    ORDER BY r.start_date, r.id
  LOOP
    v_qty := 0;
    FOR v_i IN 1..v_n LOOP
      IF v_remaining[v_i] > 0
         AND v_loaded[v_i] BETWEEN v_promo.start_date AND v_promo.end_date
         AND EXISTS (
           SELECT 1
           FROM jsonb_to_recordset(v_promo.items) AS pi(variant_id uuid, product_id uuid)
           JOIN public.product_variants pv
             ON pi.variant_id = pv.id
             OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
           WHERE pv.id = v_variants[v_i]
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
        FROM jsonb_to_recordset(v_promo.items) AS pi(variant_id uuid, product_id uuid)
        JOIN public.product_variants pv
          ON pi.variant_id = pv.id
          OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
        WHERE pv.id = v_variants[v_i]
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
$function$;

CREATE OR REPLACE FUNCTION public.trg_orders_price_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_closed constant text[] := ARRAY['closed', 'sent', 'devolución', 'devolucion'];
  v_new text := lower(trim(coalesce(NEW.status, '')));
  v_old text := '';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_old := lower(trim(coalesce(OLD.status, '')));
  END IF;

  IF v_new = ANY (v_closed) AND NOT v_old = ANY (v_closed) THEN
    INSERT INTO public.order_price_locks (order_id, promo_rules, total_at_lock)
    VALUES (NEW.id, public.fn_current_promo_rules(), 0)
    ON CONFLICT (order_id) WHERE released_at IS NULL DO NOTHING;

    UPDATE public.order_price_locks
       SET total_at_lock = public.fn_order_canonical_total(NEW.id, NEW.notes)
     WHERE order_id = NEW.id AND released_at IS NULL;

  ELSIF v_old = ANY (v_closed) AND NOT v_new = ANY (v_closed) THEN
    UPDATE public.order_price_locks
       SET released_at = now()
     WHERE order_id = NEW.id AND released_at IS NULL;
    PERFORM public.fn_order_sync_total(NEW.id);
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_orders_price_lock() FROM PUBLIC, anon, authenticated;

-- El nombre importa: corre antes que los demás AFTER de orders (alfabético), así
-- el total que se sincroniza al cerrar ya usa las reglas fijadas.
DROP TRIGGER IF EXISTS trg_orders_a_price_lock ON public.orders;
CREATE TRIGGER trg_orders_a_price_lock
  AFTER INSERT OR UPDATE OF status ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_orders_price_lock();

COMMIT;
