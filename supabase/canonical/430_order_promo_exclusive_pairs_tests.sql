-- Tests 430: correr después de aplicar 430. Solo lectura, salvo que se indique lo contrario.
-- No reescribe pedidos.

DO $$
DECLARE
  v_discount numeric;
  v_total numeric;
  v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.orders WHERE order_number = 'A60451';
  IF v_id IS NULL THEN
    RAISE NOTICE '430: A60451 no está; se omite el caso real';
    RETURN;
  END IF;

  v_discount := public.fn_order_promo_discount(v_id);
  SELECT public.fn_order_canonical_total(id, notes) INTO v_total
  FROM public.orders WHERE id = v_id;

  -- 7 unidades en dos promos 2x$24.000. Una sola promo arma 3 pares.
  -- Cubiertas: 5 x 16000 + 16500 = 96500. Cobrado por pares: 72000. Descuento: 24500.
  -- Lista cobrable 135500 − 24500 = 111000.
  IF v_discount <> 24500 THEN
    RAISE EXCEPTION '430: A60451 descuento % (esperado 24500)', v_discount;
  END IF;
  IF v_total <> 111000 THEN
    RAISE EXCEPTION '430: A60451 total canónico % (esperado 111000)', v_total;
  END IF;
END $$;
