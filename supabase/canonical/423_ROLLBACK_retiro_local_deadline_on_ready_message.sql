-- ROLLBACK 423: vuelve al comportamiento previo (timer en primer picked;
-- mensaje puede decir «hoy» con plazo ya vencido; coalesce prioriza snapshot).
-- Reaplicar cuerpos de 309/310 (start), 317 (build), 322 (record), 312 (waiting).
-- Preferible: re-ejecutar esos archivos canónicos en orden si hace falta un rollback limpio.

DROP FUNCTION IF EXISTS public.fn_refresh_local_pickup_deadline_for_ready_message(uuid);
DROP FUNCTION IF EXISTS public.fn_clear_local_pickup_timer_if_pending(uuid);
DROP FUNCTION IF EXISTS public.fn_order_has_pending_local_pickup_prep(uuid);

-- Restaurar start sin chequeo de pending (309/310):
CREATE OR REPLACE FUNCTION public.fn_start_local_pickup_timer_if_needed(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_order record;
  v_dismantle timestamptz;
  v_expires timestamptz;
BEGIN
  SELECT id, local_deferred_pickup, dismantle_at
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF v_order.id IS NULL OR NOT coalesce(v_order.local_deferred_pickup, false) THEN
    RETURN;
  END IF;

  IF v_order.dismantle_at IS NOT NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.order_items oi
    WHERE oi.order_id = p_order_id AND oi.status = 'picked'
  ) THEN
    RETURN;
  END IF;

  v_dismantle := public.fn_compute_local_pickup_deadline(now());
  v_expires := v_dismantle - interval '12 hours';

  UPDATE public.orders
  SET
    dismantle_at = v_dismantle,
    expires_at = v_expires,
    pickup_timer_started_at = now(),
    updated_at = now()
  WHERE id = p_order_id;
END;
$$;

-- Nota: para restaurar fn_build / rpc_record / rpc_mark_waiting exactos,
-- re-ejecutar 317_retiro_local_partial_missing_copy.sql,
-- 322_admin_bell_only_customer_sourced_orders.sql (función record) y
-- 312_retiro_zona_espera_deferred_stock.sql (waiting_source).
