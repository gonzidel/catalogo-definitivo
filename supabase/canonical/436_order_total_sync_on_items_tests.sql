-- Verificación post-aplicación 436. Solo lectura.
-- El comportamiento (split, cancelaciones, borrado, cierre) se probó en PGlite
-- local con las funciones de producción antes de aplicar.

DO $$
DECLARE
  v_n integer;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_trigger
  WHERE tgname IN ('trg_order_items_sync_total_ins_del', 'trg_order_items_sync_total_upd', 'trg_orders_sync_total_on_close')
    AND tgdeferrable AND tginitdeferred AND tgenabled = 'O';

  IF v_n <> 3 THEN
    RAISE EXCEPTION '436: se esperaban 3 triggers diferidos activos, hay %', v_n;
  END IF;

  IF has_function_privilege('anon', 'public.fn_order_sync_total(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_order_sync_total(uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION '436: fn_order_sync_total no debe ser ejecutable por anon/authenticated';
  END IF;
END $$;

-- Pedidos abiertos o recién cerrados cuyo total guardado no coincide con el real.
-- Después de 436 y de la corrección de datos, no debe aparecer ninguno nuevo.
SELECT o.order_number, o.status, o.total_amount AS guardado,
       public.fn_order_canonical_total(o.id, o.notes) AS real
FROM public.orders o
WHERE (o.status IN ('active', 'closing_soon')
       OR (o.status IN ('closed', 'sent') AND o.closed_at >= '2026-12-24'))
  AND o.total_amount IS DISTINCT FROM public.fn_order_canonical_total(o.id, o.notes)
ORDER BY o.order_number;
