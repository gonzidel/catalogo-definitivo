-- 423: retiro local diferido — plazo 36 h al comunicar «listo», no en el primer ✓.
--
-- Bug: fn_start_local_pickup_timer_if_needed arrancaba con el primer picked.
-- Si otro ítem quedaba días en espera Depósito, al confirmar la campana usaba
-- un dismantle_at ya vencido y el template decía «hoy a las HH:MM».
--
-- Regla canónica (docs/08_RETIRO_LOCAL.md): 36 h desde comunicar listo para retirar.
--
-- Cambios:
-- 1) No iniciar timer mientras queden awaiting_apartado / waiting.
-- 2) Al marcar waiting, limpiar timer si ya había arrancado.
-- 3) Al armar local_wait_resolved (retiro_local, con confirmados), refrescar plazo.
-- 4) Mensaje: preferir dismantle_at vivo; si el plazo ya pasó, no decir «hoy».
-- 5) Días calendario en America/Argentina/Buenos_Aires en ambos lados.

CREATE OR REPLACE FUNCTION public.fn_order_has_pending_local_pickup_prep(p_order_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.order_items oi
     WHERE oi.order_id = p_order_id
       AND lower(trim(coalesce(oi.status, ''))) IN ('awaiting_apartado', 'waiting')
  );
$$;

COMMENT ON FUNCTION public.fn_order_has_pending_local_pickup_prep(uuid) IS
  '423: true si el pedido diferido aún tiene ítems por apartar o en espera.';

CREATE OR REPLACE FUNCTION public.fn_clear_local_pickup_timer_if_pending(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_deferred boolean;
BEGIN
  SELECT coalesce(local_deferred_pickup, false)
    INTO v_deferred
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;

  IF NOT FOUND OR NOT v_deferred THEN
    RETURN;
  END IF;

  IF NOT public.fn_order_has_pending_local_pickup_prep(p_order_id) THEN
    RETURN;
  END IF;

  UPDATE public.orders
     SET dismantle_at = NULL,
         expires_at = NULL,
         pickup_timer_started_at = NULL,
         updated_at = now()
   WHERE id = p_order_id
     AND (
       dismantle_at IS NOT NULL
       OR expires_at IS NOT NULL
       OR pickup_timer_started_at IS NOT NULL
     );
END;
$$;

COMMENT ON FUNCTION public.fn_clear_local_pickup_timer_if_pending(uuid) IS
  '423: limpia plazo de retiro diferido mientras haya ítems en espera/awaiting.';

CREATE OR REPLACE FUNCTION public.fn_refresh_local_pickup_deadline_for_ready_message(p_order_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_order record;
  v_dismantle timestamptz;
  v_expires timestamptz;
BEGIN
  SELECT id, local_deferred_pickup
    INTO v_order
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;

  IF v_order.id IS NULL OR NOT coalesce(v_order.local_deferred_pickup, false) THEN
    RETURN NULL;
  END IF;

  IF public.fn_order_has_pending_local_pickup_prep(p_order_id) THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.order_items oi
     WHERE oi.order_id = p_order_id AND oi.status = 'picked'
  ) THEN
    RETURN NULL;
  END IF;

  v_dismantle := public.fn_compute_local_pickup_deadline(now());
  v_expires := v_dismantle - interval '12 hours';

  UPDATE public.orders
     SET dismantle_at = v_dismantle,
         expires_at = v_expires,
         pickup_timer_started_at = now(),
         updated_at = now()
   WHERE id = p_order_id;

  RETURN v_dismantle;
END;
$$;

COMMENT ON FUNCTION public.fn_refresh_local_pickup_deadline_for_ready_message(uuid) IS
  '423: fija 36 h (día hábil 15:00) al comunicar listo para retirar.';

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

  -- No arrancar mientras falte preparación (espera Depósito/Fábrica o awaiting).
  IF public.fn_order_has_pending_local_pickup_prep(p_order_id) THEN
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
     SET dismantle_at = v_dismantle,
         expires_at = v_expires,
         pickup_timer_started_at = now(),
         updated_at = now()
   WHERE id = p_order_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_build_retiro_local_customer_status_message(
  p_confirmed_count integer,
  p_missing_labels jsonb,
  p_pickup_deadline_at timestamptz DEFAULT NULL,
  p_dashboard_url text DEFAULT '/nj/dashboard?tab=active-order',
  p_order_number text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_missing text[];
  v_missing_count int;
  v_url text;
  v_confirmed int;
  v_count_label text;
  v_plazo_ready text := '';
  v_plazo_inline text := '';
  v_time text;
  v_days int;
  v_order_no text;
  v_pickup_hint text;
  v_now_ar date;
  v_deadline_ar date;
BEGIN
  SELECT coalesce(array_agg(x), '{}'::text[])
    INTO v_missing
    FROM jsonb_array_elements_text(coalesce(p_missing_labels, '[]'::jsonb)) AS t(x);

  v_missing_count := coalesce(array_length(v_missing, 1), 0);
  v_url := coalesce(nullif(trim(p_dashboard_url), ''), '/nj/dashboard?tab=active-order');
  v_confirmed := greatest(0, coalesce(p_confirmed_count, 0));
  v_order_no := nullif(trim(p_order_number), '');

  IF p_pickup_deadline_at IS NOT NULL THEN
    v_time := to_char(p_pickup_deadline_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI') || ' hs';
    v_now_ar := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    v_deadline_ar := (p_pickup_deadline_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    v_days := (v_deadline_ar - v_now_ar);
    -- Plazo ya pasado: no decir «hoy» (enganaba si el timer arrancó días antes).
    IF v_days < 0 THEN
      v_plazo_inline := '';
      v_plazo_ready := '';
    ELSIF v_days = 0 THEN
      v_plazo_inline := 'hoy a las ' || v_time;
      v_plazo_ready := 'Tenés tiempo hasta ' || v_plazo_inline || '.';
    ELSIF v_days = 1 THEN
      v_plazo_inline := 'mañana a las ' || v_time;
      v_plazo_ready := 'Tenés tiempo hasta ' || v_plazo_inline || '.';
    ELSE
      v_plazo_inline := 'el ' || to_char(p_pickup_deadline_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM') || ' a las ' || v_time;
      v_plazo_ready := 'Tenés tiempo hasta ' || v_plazo_inline || '.';
    END IF;
  END IF;

  IF v_missing_count = 0 THEN
    v_pickup_hint := CASE
      WHEN v_order_no IS NOT NULL THEN 'Al retirar, indicá tu nombre o número de pedido ' || v_order_no || '.'
      ELSE 'Al retirar, indicá tu nombre o número de pedido.'
    END;

    RETURN 'Hola 👋 Tu pedido ya está listo para retirar.' || E'\n\n'
      || 'Podés pasar por nuestro local en Av. Alberdi 1099.'
      || CASE WHEN v_plazo_ready <> '' THEN ' ' || v_plazo_ready ELSE '' END
      || E'\n\n' || v_pickup_hint || E'\n\n'
      || 'Podés revisar tu pedido acá: ' || v_url || ' 😊';
  END IF;

  IF v_confirmed <= 0 THEN
    RETURN 'Hola 👋 No pudimos preparar tu pedido porque los productos que elegiste ya no están disponibles.' || E'\n\n'
      || 'Podés revisar el detalle de tu pedido acá: ' || v_url || E'\n\n'
      || 'Cualquier consulta, podés escribirnos 😊';
  END IF;

  IF v_confirmed = 1 THEN
    v_count_label := '1 producto';
  ELSE
    v_count_label := v_confirmed::text || ' productos';
  END IF;

  RETURN 'Hola 👋 Tu pedido ya está listo para retirar.' || E'\n\n'
    || 'Pudimos preparar *' || v_count_label || '*, pero algunos ya no están disponibles.' || E'\n\n'
    || 'Podés pasar por nuestro local en *Av. Alberdi 1099*.'
    || CASE
         WHEN v_plazo_inline <> '' THEN ' Tenés tiempo hasta *' || v_plazo_inline || '* para retirarlo.'
         ELSE ''
       END
    || E'\n\n'
    || 'Podés revisar qué productos están listos y cuáles faltaron acá: ' || v_url || E'\n\n'
    || 'Cualquier consulta, podés escribirnos 😊';
END;
$$;

-- rpc_record: refresh plazo al listo + preferir pedido vivo sobre snapshot.
CREATE OR REPLACE FUNCTION public.rpc_record_admin_local_wait_resolution(
  p_order_id uuid,
  p_item_id uuid,
  p_outcome text,
  p_label text
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_snap public.admin_order_local_wait_snapshots%ROWTYPE;
  v_resolutions jsonb;
  v_waiting uuid;
  v_all_done boolean;
  v_confirmed int;
  v_missing jsonb;
  v_missing_arr jsonb := '[]'::jsonb;
  v_msg text;
  v_notif_id uuid;
  v_key text;
  v_lbl text;
  v_in_local boolean;
  v_in_fabrica boolean;
  v_order_number text;
  v_pickup_deadline timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Solo administradores';
  END IF;

  IF p_outcome NOT IN ('picked', 'missing') THEN
    RAISE EXCEPTION 'outcome inválido';
  END IF;

  IF NOT public.fn_order_is_customer_self_managed(p_order_id) THEN
    DELETE FROM public.admin_order_local_wait_snapshots WHERE order_id = p_order_id;
    RETURN json_build_object(
      'ok', true,
      'notification_created', false,
      'skipped', true,
      'reason', 'admin_sourced_order'
    );
  END IF;

  SELECT * INTO v_snap
    FROM public.admin_order_local_wait_snapshots
   WHERE order_id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN json_build_object('ok', true, 'notification_created', false, 'reason', 'no_snapshot');
  END IF;

  v_in_local := p_item_id = ANY (coalesce(v_snap.waiting_local_item_ids, '{}'::uuid[]));
  v_in_fabrica := p_item_id = ANY (coalesce(v_snap.waiting_fabrica_item_ids, '{}'::uuid[]));

  IF NOT v_in_local AND NOT v_in_fabrica THEN
    RETURN json_build_object('ok', true, 'notification_created', false, 'reason', 'item_not_in_snapshot');
  END IF;

  v_key := p_item_id::text;
  v_resolutions := coalesce(v_snap.resolutions, '{}'::jsonb);
  v_resolutions := v_resolutions || jsonb_build_object(
    v_key,
    jsonb_build_object(
      'outcome', p_outcome,
      'label', coalesce(nullif(trim(p_label), ''), 'Producto')
    )
  );

  UPDATE public.admin_order_local_wait_snapshots
     SET resolutions = v_resolutions, updated_at = now()
   WHERE id = v_snap.id;

  SELECT bool_and(v_resolutions ? w::text)
    INTO v_all_done
    FROM (
      SELECT unnest(coalesce(v_snap.waiting_local_item_ids, '{}'::uuid[])) AS w
      UNION
      SELECT unnest(coalesce(v_snap.waiting_fabrica_item_ids, '{}'::uuid[])) AS w
    ) pending;

  IF NOT coalesce(v_all_done, false) THEN
    RETURN json_build_object('ok', true, 'notification_created', false, 'reason', 'pending');
  END IF;

  v_confirmed := v_snap.prior_confirmed_count;
  v_missing := coalesce(v_snap.prior_missing_labels, '[]'::jsonb);

  FOR v_waiting IN
    SELECT unnest(coalesce(v_snap.waiting_local_item_ids, '{}'::uuid[]))
    UNION
    SELECT unnest(coalesce(v_snap.waiting_fabrica_item_ids, '{}'::uuid[]))
  LOOP
    v_lbl := coalesce(v_resolutions->v_waiting::text->>'label', 'Producto');
    IF coalesce(v_resolutions->v_waiting::text->>'outcome', '') = 'picked' THEN
      v_confirmed := v_confirmed + 1;
    ELSIF coalesce(v_resolutions->v_waiting::text->>'outcome', '') = 'missing' THEN
      v_missing_arr := v_missing_arr || to_jsonb(v_lbl);
    END IF;
  END LOOP;

  v_missing := v_missing || v_missing_arr;

  SELECT o.order_number, o.dismantle_at
    INTO v_order_number, v_pickup_deadline
    FROM public.orders o
   WHERE o.id = p_order_id;

  IF coalesce(v_snap.message_profile, 'shipping') = 'retiro_local' AND v_confirmed > 0 THEN
    v_pickup_deadline := public.fn_refresh_local_pickup_deadline_for_ready_message(p_order_id);
    IF v_pickup_deadline IS NULL THEN
      SELECT o.dismantle_at INTO v_pickup_deadline FROM public.orders o WHERE o.id = p_order_id;
    END IF;
  ELSE
    -- Pedido vivo primero; snapshot solo como fallback (corrige intención 316).
    v_pickup_deadline := coalesce(v_pickup_deadline, v_snap.pickup_deadline_at);
  END IF;

  IF coalesce(v_snap.message_profile, 'shipping') = 'retiro_local' THEN
    v_msg := public.fn_build_retiro_local_customer_status_message(
      v_confirmed,
      v_missing,
      v_pickup_deadline,
      v_snap.dashboard_url,
      v_order_number
    );
  ELSE
    v_msg := public.fn_build_customer_status_message(
      v_confirmed,
      v_missing,
      v_snap.dashboard_url
    );
  END IF;

  INSERT INTO public.admin_order_message_notifications (
    order_id, customer_name, customer_phone, message, kind
  )
  VALUES (
    p_order_id,
    v_snap.customer_name,
    v_snap.customer_phone,
    v_msg,
    'local_wait_resolved'
  )
  RETURNING id INTO v_notif_id;

  DELETE FROM public.admin_order_local_wait_snapshots WHERE id = v_snap.id;

  RETURN json_build_object(
    'ok', true,
    'notification_created', true,
    'notification_id', v_notif_id,
    'message', v_msg
  );
END;
$$;

-- Al pasar a waiting: limpiar timer prematuro (p. ej. ✓ + ⏳ en el mismo Confirmar).
CREATE OR REPLACE FUNCTION public.rpc_mark_order_item_waiting_source(
  p_item_id uuid,
  p_source_code text,
  p_checked_by uuid
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_row record;
  v_order_id uuid;
  v_warehouse_id uuid;
  v_all_picked boolean;
  v_deferred_pending boolean;
  v_status text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Solo administradores pueden marcar ítems en espera';
  END IF;

  IF p_source_code NOT IN ('general', 'venta-publico') THEN
    RAISE EXCEPTION 'Código de depósito inválido: %', p_source_code;
  END IF;

  SELECT id INTO v_warehouse_id
  FROM public.warehouses
  WHERE code = p_source_code
  LIMIT 1;

  IF v_warehouse_id IS NULL THEN
    RAISE EXCEPTION 'Depósito no encontrado: %', p_source_code;
  END IF;

  SELECT
    oi.*,
    o.local_deferred_pickup
  INTO v_row
  FROM public.order_items oi
  JOIN public.orders o ON o.id = oi.order_id
  WHERE oi.id = p_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ítem no encontrado';
  END IF;

  v_order_id := v_row.order_id;
  v_status := lower(trim(coalesce(v_row.status, '')));

  IF v_status NOT IN ('reserved', 'awaiting_apartado', 'waiting') THEN
    RAISE EXCEPTION 'Estado inválido para marcar en espera: %', v_row.status;
  END IF;

  v_deferred_pending := coalesce(v_row.local_deferred_pickup, false)
    AND (
      v_status = 'awaiting_apartado'
      OR coalesce(v_row.deferred_stock_pending, false)
    );

  UPDATE public.order_items
  SET
    status = 'waiting',
    checked_by = p_checked_by,
    checked_at = now(),
    deferred_stock_pending = CASE WHEN v_deferred_pending THEN true ELSE deferred_stock_pending END,
    updated_at = now()
  WHERE id = p_item_id;

  DELETE FROM public.order_item_stock_sources
  WHERE order_item_id = p_item_id;

  IF coalesce(v_row.quantity, 0) > 0 THEN
    INSERT INTO public.order_item_stock_sources (order_item_id, warehouse_id, qty)
    VALUES (p_item_id, v_warehouse_id, v_row.quantity);
  END IF;

  PERFORM public.fn_clear_local_pickup_timer_if_pending(v_order_id);

  SELECT public.has_all_items_picked(v_order_id) INTO v_all_picked;

  RETURN json_build_object(
    'order_id', v_order_id,
    'all_items_picked', v_all_picked,
    'source_code', p_source_code,
    'deferred_pending', v_deferred_pending
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_order_has_pending_local_pickup_prep(uuid) FROM public;
REVOKE ALL ON FUNCTION public.fn_clear_local_pickup_timer_if_pending(uuid) FROM public;
REVOKE ALL ON FUNCTION public.fn_refresh_local_pickup_deadline_for_ready_message(uuid) FROM public;
REVOKE ALL ON FUNCTION public.fn_start_local_pickup_timer_if_needed(uuid) FROM public;
REVOKE ALL ON FUNCTION public.fn_build_retiro_local_customer_status_message(integer, jsonb, timestamptz, text, text) FROM public;
REVOKE ALL ON FUNCTION public.rpc_record_admin_local_wait_resolution(uuid, uuid, text, text) FROM public;
REVOKE ALL ON FUNCTION public.rpc_mark_order_item_waiting_source(uuid, text, uuid) FROM public;

GRANT EXECUTE ON FUNCTION public.fn_build_retiro_local_customer_status_message(integer, jsonb, timestamptz, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_admin_local_wait_resolution(uuid, uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_mark_order_item_waiting_source(uuid, text, uuid) TO authenticated;
