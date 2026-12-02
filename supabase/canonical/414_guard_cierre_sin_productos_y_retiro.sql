-- 414_guard_cierre_sin_productos_y_retiro.sql
--
-- NO APLICAR sin aprobación explícita (reglas FYL-Supabase-Production-Safety).
--
-- Caso A59569 (Danna Duarte, 2026-11-27 → 2026-12-02): un pedido sin ningún producto activo (los 4 ítems
-- cancelados por la clienta) terminó `closed`, total $0, y generó el aviso "tu pedido fue finalizado,
-- total $0, abonalo al transportista" para una clienta que retiraba en el local. Además el pedido había
-- sido enviado al tablero Retiro (notes.kanban_scope = local_pickup) con transporte SEDE.
--
-- Causas (verificadas en canonical):
--   1) rpc_close_order (354) solo bloquea ítems reserved/waiting/awaiting_apartado: no exige que haya
--      al menos un producto apartado. Un pedido con todo cancelado se cierra.
--   2) rpc_customer_request_close (351) cierra como envío si el TRANSPORTE no es "retira local"; ignora
--      notes.kanban_scope / local_deferred_pickup (el pedido ya puesto en Retiro por el admin).
--   3) rpc_enqueue_customer_closed_notifications (321) arma el aviso si la clienta cierra O si
--      notes.customer_requested_close sigue en true (queda para siempre), aunque el cierre lo haga un
--      admin, y no mira ni total $0 ni el tablero Retiro.
--
-- Cambios (CREATE OR REPLACE, mismas firmas y GRANTs; no cambia checkout, stock, precios ni idempotencia):
--   SECCIÓN 1  rpc_close_order: exige >=1 ítem `picked` con cantidad > 0.
--              Error: 'No se puede cerrar un pedido sin productos'.
--   SECCIÓN 2  rpc_customer_request_close: exige >=1 producto vigente (reserved/waiting/awaiting_apartado/
--              picked); y un pedido puesto en Retiro (kanban_scope = local_pickup o local_deferred_pickup)
--              solo deja el flag, igual que "retira local": NO se cierra como envío.
--   SECCIÓN 3  rpc_enqueue_customer_closed_notifications: no encola aviso si el total de productos es <= 0
--              ni si el pedido está en el tablero Retiro (se cobra en el local). Marca fulfillment 'ready'
--              como las demás ramas "skipped". Cierres de envío normales: sin cambios.
--
-- DECISIÓN DE NEGOCIO A CONFIRMAR (sección 2 y 3, parte Retiro): "un pedido que el admin puso en Retiro se
-- cobra en el local y no recibe el mensaje de transportista". Es coherente con docs/FYL-Obsidian/05-FLUJO-
-- PEDIDOS.md (botón Local / Enviar al local) pero NO está escrito como regla canónica. Si no se confirma,
-- quitar solo esos dos bloques marcados con "-- [RETIRO]"; las guardas de "sin productos" son independientes.
--
-- Riesgo: BAJO-MEDIO (funciones críticas de cierre). Rollback: 414_ROLLBACK_guard_cierre_sin_productos_y_retiro.sql
-- Verificación: 414_guard_cierre_sin_productos_y_retiro_tests.sql (solo lectura).

-- =============================================================================
-- Guardas de drift: aborta si producción no está en la versión canónica esperada
-- =============================================================================
DO $$
DECLARE
  v_def text;
  v_comment text;
BEGIN
  SELECT obj_description('public.rpc_close_order(uuid,text)'::regprocedure, 'pg_proc') INTO v_comment;
  IF coalesce(v_comment, '') !~ '^canonical:354([[:space:]]|$)' THEN
    RAISE EXCEPTION 'Guard 414: rpc_close_order fuera de canon (esperado canonical:354, actual: %)',
      coalesce(v_comment, '<sin comentario>');
  END IF;

  SELECT pg_get_functiondef('public.rpc_customer_request_close(uuid)'::regprocedure) INTO v_def;
  IF position('rpc_close_order(p_order_id, NULL)' in v_def) = 0
     OR position('lower(v_transport_name) IN' in v_def) = 0 THEN
    RAISE EXCEPTION 'Guard 414: rpc_customer_request_close no coincide con canonical:351';
  END IF;

  SELECT obj_description('public.rpc_enqueue_customer_closed_notifications(uuid)'::regprocedure, 'pg_proc')
    INTO v_comment;
  IF coalesce(v_comment, '') NOT LIKE 'Campana cierre: solo auto-gestión clienta%' THEN
    RAISE EXCEPTION 'Guard 414: rpc_enqueue_customer_closed_notifications no coincide con canonical:321 (%)',
      coalesce(v_comment, '<sin comentario>');
  END IF;
END $$;

-- =============================================================================
-- SECCIÓN 1: rpc_close_order exige al menos un producto apartado
-- =============================================================================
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
  v_picked_count int;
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

  -- 414: un pedido sin ningún producto apartado no se cierra (caso A59569: todo cancelado → closed, $0).
  SELECT count(*)
  INTO v_picked_count
  FROM public.order_items
  WHERE order_id = p_order_id
    AND lower(trim(coalesce(status, ''))) = 'picked'
    AND coalesce(quantity, 0) > 0;

  IF v_picked_count = 0 THEN
    RAISE EXCEPTION 'No se puede cerrar un pedido sin productos';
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
  'canonical:414 | Cierra pedido; exige >=1 ítem picked (414); excluye missing del total (354); pago por transporte (351).';

-- =============================================================================
-- SECCIÓN 2: rpc_customer_request_close
--   - exige al menos un producto vigente
--   - [RETIRO] pedido puesto en Retiro solo deja el flag (no se cierra como envío)
-- =============================================================================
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
  v_live_count int;
  v_transport_name text := '';
  v_is_local_pickup boolean := false;
  v_closed boolean := false;
BEGIN
  SELECT o.id, o.customer_id, o.status, o.notes, o.dismantle_at, o.transport_id, o.local_deferred_pickup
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

  -- 414: no se puede pedir cierre de un pedido sin productos vigentes.
  SELECT count(*)::int
  INTO v_live_count
  FROM public.order_items
  WHERE order_id = p_order_id
    AND lower(trim(coalesce(status, ''))) IN ('reserved', 'waiting', 'awaiting_apartado', 'picked')
    AND coalesce(quantity, 0) > 0;

  IF coalesce(v_live_count, 0) = 0 THEN
    RAISE EXCEPTION 'El pedido no tiene productos para enviar';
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
    lower(v_transport_name) IN ('retira local', 'retiro de local')
    -- [RETIRO] el admin ya lo puso en el tablero Retiro (botón Local / Enviar al local) o es retiro diferido
    OR coalesce(v_notes->>'kanban_scope', '') = 'local_pickup'
    OR coalesce(v_order.local_deferred_pickup, false);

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
  'Cliente: marca customer_requested_close. Exige productos vigentes (414). Si ya listo y no es retiro local ni está en Retiro (414), cierra vía rpc_close_order (pago por transporte). Retiro solo deja el flag.';

-- =============================================================================
-- SECCIÓN 3: rpc_enqueue_customer_closed_notifications
--   - sin aviso si el total de productos es <= 0
--   - [RETIRO] sin aviso de transportista si el pedido está en el tablero Retiro
-- =============================================================================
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
  v_local_deferred boolean;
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
         coalesce(o.notes::jsonb, '{}'::jsonb),
         coalesce(o.local_deferred_pickup, false)
    INTO v_customer_id, v_payment_method, v_notes, v_local_deferred
    FROM public.orders o
   WHERE o.id = p_order_id;

  IF v_customer_id IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'order_not_found');
  END IF;

  -- Clienta auto-gestiona: el caller es el dueño del pedido.
  v_is_customer_caller := (auth.uid() = v_customer_id);

  -- Pedido iniciado por la clienta (dashboard) y auto-cerrado después por admin.
  v_customer_requested_close := coalesce(
    (v_notes->>'customer_requested_close')::boolean,
    false
  );

  v_self_service := v_is_customer_caller OR v_customer_requested_close;

  -- Cierre manual admin (sin pedido de la clienta): sin campana, liberado en closed-orders.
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

  -- [RETIRO] 414: pedido en el tablero Retiro → se cobra en el local, no hay mensaje de transportista.
  IF coalesce(v_notes->>'kanban_scope', '') = 'local_pickup' OR v_local_deferred THEN
    UPDATE public.orders
       SET closed_fulfillment_status = 'ready'
     WHERE id = p_order_id;
    RETURN json_build_object('ok', true, 'skipped', true, 'reason', 'retiro_board');
  END IF;

  -- 414: sin productos no hay nada que avisar (caso A59569: "total $0").
  v_total := public.fn_compute_closed_order_products_total(p_order_id);
  IF coalesce(v_total, 0) <= 0 THEN
    UPDATE public.orders
       SET closed_fulfillment_status = 'ready'
     WHERE id = p_order_id;
    RETURN json_build_object('ok', true, 'skipped', true, 'reason', 'empty_total');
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
  'Campana cierre: solo auto-gestión clienta (dashboard) o auto-cierre tras customer_requested_close. Cierre manual admin → skip. 414: sin aviso si total <= 0 o pedido en tablero Retiro.';

SELECT pg_notify('pgrst', 'reload schema');
