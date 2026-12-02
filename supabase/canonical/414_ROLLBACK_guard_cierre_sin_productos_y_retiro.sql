-- 414_ROLLBACK_guard_cierre_sin_productos_y_retiro.sql
--
-- Restaura las definiciones previas a 414:
--   rpc_close_order                         -> canonical:354
--   rpc_customer_request_close              -> canonical:351
--   rpc_enqueue_customer_closed_notifications -> canonical:321
-- NO APLICAR sin aprobación explícita.

CREATE OR REPLACE FUNCTION public.rpc_close_order(
  p_order_id uuid,
  p_payment_method text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_customer_id uuid;
  v_is_admin boolean;
  v_status text;
  v_dismantle_at timestamptz;
  v_pending_count int;
  v_payment_method text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) INTO v_is_admin;

  SELECT customer_id, status, dismantle_at
  INTO v_customer_id, v_status, v_dismantle_at
  FROM public.orders
  WHERE id = p_order_id;

  IF v_customer_id IS NULL THEN
    RAISE EXCEPTION 'Pedido no encontrado';
  END IF;

  IF v_status = 'expired' THEN
    RAISE EXCEPTION 'Pedido vencido';
  END IF;

  IF v_dismantle_at IS NOT NULL AND now() >= v_dismantle_at THEN
    RAISE EXCEPTION 'Pedido vencido';
  END IF;

  IF NOT v_is_admin AND v_customer_id != auth.uid() THEN
    RAISE EXCEPTION 'No tienes permiso para cerrar este pedido';
  END IF;

  SELECT count(*)
  INTO v_pending_count
  FROM public.order_items
  WHERE order_id = p_order_id
    AND status IN ('reserved', 'waiting', 'awaiting_apartado');

  IF v_pending_count > 0 THEN
    RAISE EXCEPTION 'No se puede cerrar: hay % ítem(s) todavía reservado(s) o en espera', v_pending_count;
  END IF;

  -- 354: asegurar que líneas missing no queden facturadas (A57282).
  PERFORM public.fn_orders_exclude_missing_from_total(p_order_id);

  v_payment_method := public.fn_resolve_order_close_payment_method(
    p_order_id,
    p_payment_method
  );

  UPDATE public.orders
  SET status = 'closed',
      payment_method = v_payment_method,
      closed_at = now(),
      updated_at = now()
  WHERE id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se pudo cerrar el pedido.';
  END IF;

  PERFORM public.rpc_enqueue_customer_closed_notifications(p_order_id);
END;
$function$;

COMMENT ON FUNCTION public.rpc_close_order(uuid, text) IS
  'canonical:354 | Cierra pedido; excluye missing del total (354); pago por transporte (351).';

CREATE OR REPLACE FUNCTION public.rpc_customer_request_close(p_order_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_order record;
  v_notes jsonb;
  v_pending_count int;
  v_transport_name text := '';
  v_is_local_pickup boolean := false;
  v_closed boolean := false;
BEGIN
  SELECT o.id, o.customer_id, o.status, o.notes, o.dismantle_at, o.transport_id
  INTO v_order
  FROM public.orders o
  WHERE o.id = p_order_id
  FOR UPDATE;

  IF v_order.id IS NULL THEN
    RAISE EXCEPTION 'Pedido no encontrado';
  END IF;

  IF v_order.customer_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'No tenés permiso para modificar este pedido';
  END IF;

  IF lower(trim(coalesce(v_order.status, ''))) NOT IN ('active', 'closing_soon') THEN
    RAISE EXCEPTION 'El pedido no está en un estado que permita solicitar cierre';
  END IF;

  IF v_order.dismantle_at IS NOT NULL AND now() >= v_order.dismantle_at THEN
    RAISE EXCEPTION 'Pedido vencido';
  END IF;

  v_notes := coalesce(v_order.notes::jsonb, '{}'::jsonb);
  v_notes := jsonb_set(v_notes, '{customer_requested_close}', 'true'::jsonb);

  UPDATE public.orders
  SET notes = v_notes::text,
      updated_at = now()
  WHERE id = p_order_id;

  SELECT count(*)::int
  INTO v_pending_count
  FROM public.order_items
  WHERE order_id = p_order_id
    AND status IN ('reserved', 'waiting', 'awaiting_apartado');

  SELECT coalesce(nullif(trim(t.name), ''), '')
  INTO v_transport_name
  FROM public.transports t
  WHERE t.id = v_order.transport_id;

  v_transport_name := coalesce(v_transport_name, '');
  v_is_local_pickup :=
    lower(v_transport_name) IN ('retira local', 'retiro de local');

  IF coalesce(v_pending_count, 0) = 0 AND NOT v_is_local_pickup THEN
    -- NULL → rpc_close_order resuelve Contra Reembolso / Pagado por transporte
    PERFORM public.rpc_close_order(p_order_id, NULL);
    v_closed := true;
  END IF;

  RETURN json_build_object(
    'ok', true,
    'order_id', p_order_id,
    'closed', v_closed,
    'pending_items', coalesce(v_pending_count, 0),
    'local_pickup', v_is_local_pickup
  );
END;
$function$;

COMMENT ON FUNCTION public.rpc_customer_request_close(uuid) IS
  'Cliente: marca customer_requested_close. Si ya listo y no es retiro local, cierra vía rpc_close_order (pago por transporte). Retiro local solo deja el flag.';

CREATE OR REPLACE FUNCTION public.rpc_enqueue_customer_closed_notifications(p_order_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_transport text;
  v_category text;
  v_total numeric;
  v_customer_name text;
  v_customer_phone text;
  v_customer_id uuid;
  v_payment_method text;
  v_notes jsonb;
  v_msg text;
  v_kind text;
  v_notif_id uuid;
  v_fulfillment text;
  v_is_admin boolean;
  v_is_customer_caller boolean;
  v_customer_requested_close boolean;
  v_self_service boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
    INTO v_is_admin;

  SELECT o.customer_id,
         o.payment_method,
         coalesce(o.notes::jsonb, '{}'::jsonb)
    INTO v_customer_id, v_payment_method, v_notes
    FROM public.orders o
   WHERE o.id = p_order_id;

  IF v_customer_id IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'order_not_found');
  END IF;

  v_is_customer_caller := (auth.uid() = v_customer_id);

  v_customer_requested_close := coalesce(
    (v_notes->>'customer_requested_close')::boolean,
    false
  );

  v_self_service := v_is_customer_caller OR v_customer_requested_close;

  IF NOT v_self_service THEN
    UPDATE public.orders
       SET closed_fulfillment_status = 'ready',
           payment_confirmed_at = coalesce(payment_confirmed_at, now())
     WHERE id = p_order_id;
    RETURN json_build_object(
      'ok', true,
      'skipped', true,
      'reason', 'admin_manual_close'
    );
  END IF;

  v_transport := public.fn_resolve_order_transport_name(p_order_id);
  v_category := public.fn_effective_closed_fulfillment_category(
    v_transport,
    v_customer_id,
    v_payment_method
  );

  IF v_category IN ('local_pickup', 'other') THEN
    UPDATE public.orders
       SET closed_fulfillment_status = 'ready',
           payment_confirmed_at = coalesce(payment_confirmed_at, now())
     WHERE id = p_order_id;
    RETURN json_build_object('ok', true, 'skipped', true, 'reason', v_category);
  END IF;

  SELECT coalesce(c.full_name, 'Cliente'), c.phone
    INTO v_customer_name, v_customer_phone
    FROM public.customers c
   WHERE c.id = v_customer_id;

  v_total := public.fn_compute_closed_order_products_total(p_order_id);

  IF v_category = 'cod' THEN
    v_kind := 'customer_closed_cod';
    v_msg := public.fn_build_closed_order_cod_message(v_transport, v_total);
    v_fulfillment := 'ready';
  ELSIF v_category = 'transfer' THEN
    v_kind := 'customer_closed_transfer';
    v_msg := public.fn_build_closed_order_transfer_message(v_transport, v_total);
    v_fulfillment := 'awaiting_customer_message';
  ELSIF v_category = 'correo' THEN
    UPDATE public.orders
       SET closed_fulfillment_status = 'awaiting_correo_cost',
           correo_shipping_cost = NULL
     WHERE id = p_order_id;
    RETURN json_build_object('ok', true, 'skipped', true, 'reason', 'awaiting_correo_cost');
  ELSE
    RETURN json_build_object('ok', true, 'skipped', true);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_order_message_notifications
     WHERE order_id = p_order_id
       AND kind = v_kind
       AND dismissed_at IS NULL
  ) THEN
    RETURN json_build_object('ok', true, 'duplicate', true);
  END IF;

  INSERT INTO public.admin_order_message_notifications (
    order_id, customer_name, customer_phone, message, kind
  )
  VALUES (p_order_id, v_customer_name, v_customer_phone, v_msg, v_kind)
  RETURNING id INTO v_notif_id;

  UPDATE public.orders
     SET closed_fulfillment_status = v_fulfillment
   WHERE id = p_order_id;

  RETURN json_build_object(
    'ok', true,
    'notification_id', v_notif_id,
    'kind', v_kind,
    'fulfillment_status', v_fulfillment,
    'self_service', true
  );
END;
$$;

COMMENT ON FUNCTION public.rpc_enqueue_customer_closed_notifications(uuid) IS
  'Campana cierre: solo auto-gestión clienta (dashboard) o auto-cierre tras customer_requested_close. Cierre manual admin → skip.';

SELECT pg_notify('pgrst', 'reload schema');
