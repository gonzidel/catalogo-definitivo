-- 438b: fija el precio de los pedidos que ya estaban cerrados sin cobro probado.
-- Correr DESPUÉS de 438. Es un INSERT en order_price_locks: no toca orders.
-- Todo o nada: si una promo cambió desde el 30/12 o algún total ya no da el
-- valor de la lista, aborta sin fijar nada.
--
-- Rollback:
--   DELETE FROM public.order_price_locks WHERE source = '438b';

BEGIN;

CREATE TEMP TABLE _lock_expected (order_number text PRIMARY KEY, expected numeric NOT NULL) ON COMMIT DROP;

INSERT INTO _lock_expected VALUES
  -- Sin marca de pago (15)
  ('A60494', 296500),
  ('A60575', 38000),
  ('A60598', 16000),
  ('A60607', 293800),
  ('A60452', 44500),
  ('A60687', 12000),
  ('A60694', 56500),
  ('A60744', 43500),
  ('A60707', 362400),
  ('A60751', 447200),
  ('A60737', 91000),
  ('A60742', 194500),
  ('A60786', 71000),
  ('A60784', 22000),
  ('A60774', 158300),
  -- Marcados como pagados por el sistema, sin comprobante de cobro (24)
  ('A56449', 299700),
  ('A56466', 54800),
  ('A56377', 91500),
  ('A56383', 101300),
  ('A56385', 164800),
  ('A56471', 54500),
  ('A56384', 88400),
  ('A56463', 90000),
  ('A56461', 43800),
  ('A56380', 372600),
  ('A56520', 115500),
  ('A56515', 154400),
  ('A56462', 161500),
  ('A56681', 187800),
  ('A56718', 92000),
  ('A60513', 148900),
  ('A60516', 90900),
  ('A60500', 57000),
  ('A60545', 140300),
  ('A60338', 34200),
  ('A60702', 108000),
  ('A60649', 61500),
  ('A60705', 44900),
  ('A60619', 49800);

DO $$
DECLARE
  v_bad text;
BEGIN
  -- Las reglas que se guardan son las de hoy: solo sirven si siguen siendo las
  -- que regían al cierre (una única promo activa, sin cambios desde el 19/12).
  IF EXISTS (
    SELECT 1 FROM public.promotions
    WHERE status = 'active'
      AND (id <> '3a4a995d-4d8a-4589-a55d-026a4c68b623'
           OR updated_at > timestamptz '2026-12-19 14:38:26+00')
  ) THEN
    RAISE EXCEPTION '438b: las promos cambiaron desde que se armó la lista; revisar antes de fijar';
  END IF;

  INSERT INTO public.order_price_locks (order_id, locked_at, promo_rules, total_at_lock, source)
  SELECT o.id, o.closed_at, public.fn_current_promo_rules(), e.expected, '438b'
  FROM _lock_expected e
  JOIN public.orders o ON o.order_number = e.order_number
  WHERE o.status = 'closed' AND o.closed_at IS NOT NULL
  ON CONFLICT (order_id) WHERE released_at IS NULL DO NOTHING;

  SELECT string_agg(format('%s esperado %s, da %s', o.order_number, l.total_at_lock,
                           public.fn_order_canonical_total(o.id, o.notes)), '; ')
  INTO v_bad
  FROM public.order_price_locks l
  JOIN public.orders o ON o.id = l.order_id
  WHERE l.source = '438b' AND l.released_at IS NULL
    AND public.fn_order_canonical_total(o.id, o.notes) IS DISTINCT FROM l.total_at_lock;

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '438b: totales distintos de lo aprobado: %', v_bad;
  END IF;
END;
$$;

COMMIT;
