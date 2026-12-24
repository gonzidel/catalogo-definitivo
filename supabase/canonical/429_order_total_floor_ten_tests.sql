-- Tests 429: correr después de aplicar 429, dentro de una transacción que se revierte.
-- No escribe totales de pedidos reales fuera del savepoint.

DO $$
BEGIN
  IF public.fn_order_floor_ten(48857) <> 48850 THEN
    RAISE EXCEPTION '429: 48857 debía quedar en 48850, quedó %', public.fn_order_floor_ten(48857);
  END IF;
  IF public.fn_order_floor_ten(86642.86) <> 86640 THEN
    RAISE EXCEPTION '429: 86642.86 debía quedar en 86640, quedó %', public.fn_order_floor_ten(86642.86);
  END IF;
  IF public.fn_order_floor_ten(48850) <> 48850 THEN
    RAISE EXCEPTION '429: un múltiplo de 10 no debe cambiar';
  END IF;
  IF public.fn_order_floor_ten(0) <> 0 OR public.fn_order_floor_ten(-5) <> 0 THEN
    RAISE EXCEPTION '429: cero o negativo debe quedar en 0';
  END IF;
  IF public.fn_order_floor_ten(9.99) <> 0 THEN
    RAISE EXCEPTION '429: menos de 10 debe quedar en 0';
  END IF;
END $$;

DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(o.order_number, ',' ORDER BY o.order_number)
  INTO v_bad
  FROM public.orders o
  WHERE o.status IN ('active', 'closing_soon', 'closed', 'sent')
    AND public.fn_order_canonical_total(o.id, o.notes) <> public.fn_order_floor_ten(public.fn_order_canonical_total(o.id, o.notes));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '429: total canónico no quedó en decena: %', v_bad;
  END IF;
END $$;

-- La próxima escritura del total de un pedido cerrado pasa por el trigger y queda en decena.
SAVEPOINT t429;
DO $$
DECLARE
  v_id uuid;
  v_total numeric;
BEGIN
  SELECT id INTO v_id FROM public.orders WHERE order_number = 'A60451';
  IF v_id IS NULL THEN
    RAISE NOTICE '429: A60451 no está; se omite el caso real';
    RETURN;
  END IF;

  UPDATE public.orders
  SET total_amount = total_amount
  WHERE id = v_id
  RETURNING total_amount INTO v_total;

  IF v_total <> public.fn_order_floor_ten(v_total) OR v_total <> trunc(v_total) THEN
    RAISE EXCEPTION '429: A60451 quedó en %', v_total;
  END IF;
END $$;
ROLLBACK TO SAVEPOINT t429;
