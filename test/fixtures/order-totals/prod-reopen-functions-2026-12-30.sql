-- Definiciones desplegadas en fyl-core (pg_get_functiondef, 2026-12-30) para los caminos de reapertura.

CREATE OR REPLACE FUNCTION public.rpc_customer_reopen_order_for_editing(p_order_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_order record;
  v_notes_obj jsonb;
  v_was_requested_close boolean;
  v_short_dismantle timestamptz;
  v_new_dismantle timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT id, customer_id, status, notes, dismantle_at
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF v_order.id IS NULL THEN
    RAISE EXCEPTION 'Pedido no encontrado';
  END IF;

  IF v_order.customer_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'No tenés permiso para modificar este pedido';
  END IF;

  v_notes_obj := '{}'::jsonb;
  IF v_order.notes IS NOT NULL AND trim(v_order.notes) <> '' THEN
    BEGIN
      v_notes_obj := v_order.notes::jsonb;
      IF jsonb_typeof(v_notes_obj) <> 'object' THEN
        v_notes_obj := '{}'::jsonb;
      END IF;
    EXCEPTION
      WHEN others THEN
        v_notes_obj := '{}'::jsonb;
    END;
  END IF;

  v_was_requested_close := coalesce((v_notes_obj->>'customer_requested_close')::boolean, false);

  IF v_order.status <> 'closed' AND NOT v_was_requested_close THEN
    RAISE EXCEPTION 'Este pedido no está en preparación, no corresponde reabrirlo para editar';
  END IF;

  v_short_dismantle := public.fn_compute_order_deadline(now(), 1);
  IF v_order.dismantle_at IS NOT NULL AND v_order.dismantle_at > v_short_dismantle THEN
    v_new_dismantle := v_order.dismantle_at;
  ELSE
    v_new_dismantle := v_short_dismantle;
  END IF;

  v_notes_obj := v_notes_obj - 'customer_requested_close';

  UPDATE public.orders
  SET
    status = 'active',
    closed_at = NULL,
    dismantle_at = v_new_dismantle,
    notes = v_notes_obj::text,
    updated_at = now()
  WHERE id = p_order_id;

  PERFORM public.fn_retract_unsent_customer_closed_notifications(p_order_id);

  RETURN json_build_object(
    'ok', true,
    'order_id', p_order_id,
    'dismantle_at', v_new_dismantle
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_reopen_order(p_order_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_customer_id uuid;
  v_status text;
  v_other_id uuid;
BEGIN
  SELECT customer_id, status
  INTO v_customer_id, v_status
  FROM public.orders
  WHERE id = p_order_id;

  IF v_customer_id IS NULL THEN
    RAISE EXCEPTION 'Pedido no encontrado';
  END IF;

  IF v_customer_id != auth.uid() THEN
    RAISE EXCEPTION 'No tienes permiso para modificar este pedido';
  END IF;

  IF (v_status IS NULL OR trim(lower(v_status)) != 'closed') THEN
    RAISE EXCEPTION 'Solo se puede modificar un pedido que esté en estado "Preparando pedido"';
  END IF;

  SELECT o.id INTO v_other_id
  FROM public.orders o
  WHERE o.customer_id = v_customer_id
    AND o.id <> p_order_id
    AND o.status IN ('active', 'closing_soon')
  ORDER BY o.created_at DESC
  LIMIT 1;

  IF v_other_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM public.order_items oi
      WHERE oi.order_id = v_other_id
        AND public.order_item_status_is_operacional(oi.status)
    ) THEN
      RAISE EXCEPTION 'Ya tenés un pedido en curso. Cerrá o gestioná ese pedido antes de modificar este.';
    END IF;

    PERFORM public.maint_try_delete_order_if_eligible(v_other_id, 'rpc_reopen_order_cleanup');

    SELECT o.id INTO v_other_id
    FROM public.orders o
    WHERE o.customer_id = v_customer_id
      AND o.id <> p_order_id
      AND o.status IN ('active', 'closing_soon')
    ORDER BY o.created_at DESC
    LIMIT 1;

    IF v_other_id IS NOT NULL THEN
      IF EXISTS (
        SELECT 1
        FROM public.order_items oi
        WHERE oi.order_id = v_other_id
          AND public.order_item_status_is_operacional(oi.status)
      ) THEN
        RAISE EXCEPTION 'Ya tenés un pedido en curso. Cerrá o gestioná ese pedido antes de modificar este.';
      END IF;
      RAISE EXCEPTION 'No se pudo preparar la reapertura: conflicto con otro pedido abierto. Recargá la página e intentá de nuevo.';
    END IF;
  END IF;

  BEGIN
    UPDATE public.orders
    SET status = 'active',
        closed_at = NULL,
        updated_at = now()
    WHERE id = p_order_id;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE EXCEPTION 'No se pudo reabrir: ya existe otro pedido abierto para tu cuenta. Recargá e intentá de nuevo.';
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.orders o
    WHERE o.id = p_order_id AND trim(lower(o.status)) = 'active'
  ) THEN
    RAISE EXCEPTION 'No se pudo reabrir el pedido.';
  END IF;

  PERFORM public.fn_retract_unsent_customer_closed_notifications(p_order_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_revert_order_to_picked(p_order_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  -- Verificar que el usuario es admin
  if not exists (
    select 1 from public.admins
    where user_id = auth.uid()
  ) then
    raise exception 'Solo administradores pueden revertir pedidos';
  end if;

  -- Verificar que el pedido existe y está cerrado
  if not exists (
    select 1 from public.orders
    where id = p_order_id
      and status = 'closed'
  ) then
    raise exception 'El pedido no existe o no está cerrado';
  end if;

  -- Revertir el estado del pedido a "active" (válido en orders_status_check; los ítems siguen en picked)
  update public.orders
     set status = 'active',
         updated_at = now()
   where id = p_order_id;

  if not found then
    raise exception 'No se pudo revertir el pedido.';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_reopen_expired_order(p_order_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_order record;
  v_notes_obj jsonb;
  v_admin_uses int;
  v_new_dismantle timestamptz;
  v_items_restored int := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Solo administradores pueden reabrir pedidos vencidos';
  END IF;

  SELECT id, status, notes
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF v_order.id IS NULL THEN
    RAISE EXCEPTION 'Pedido no encontrado';
  END IF;

  IF lower(trim(coalesce(v_order.status, ''))) <> 'expired' THEN
    RAISE EXCEPTION 'Solo se puede reabrir un pedido en estado "expired"';
  END IF;

  -- Restaura a 'picked' SIN tocar stock (carga masiva QR / productos ya apartados
  -- físicamente). Ver docs/FYL-Obsidian/60 y 65.
  UPDATE public.order_items
  SET status = 'picked', updated_at = now()
  WHERE order_id = p_order_id
    AND status = 'expired';

  GET DIAGNOSTICS v_items_restored = ROW_COUNT;

  v_notes_obj := '{}'::jsonb;
  IF v_order.notes IS NOT NULL AND trim(v_order.notes) <> '' THEN
    BEGIN
      v_notes_obj := v_order.notes::jsonb;
      IF jsonb_typeof(v_notes_obj) <> 'object' THEN
        v_notes_obj := '{}'::jsonb;
      END IF;
    EXCEPTION WHEN others THEN
      v_notes_obj := '{}'::jsonb;
    END;
  END IF;
  v_admin_uses := COALESCE((v_notes_obj->>'admin_enable_24h_uses')::int, 0);
  v_new_dismantle := public.fn_compute_order_deadline(now(), 1);

  UPDATE public.orders
  SET status = 'active',
      expired_at = NULL,
      dismantle_at = v_new_dismantle,
      notes = (v_notes_obj || jsonb_build_object(
        'admin_enable_24h_uses', v_admin_uses + 1,
        'admin_reopened_from_expired_at', now()
      ))::text,
      updated_at = now()
  WHERE id = p_order_id;

  RETURN json_build_object(
    'ok', true,
    'order_id', p_order_id,
    'items_restored_to_picked', v_items_restored,
    'dismantle_at', v_new_dismantle
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_add_order_items_atomic(p_order_id uuid, p_payload jsonb, p_idempotency_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_uid uuid;
  v_hash text;
  v_inserted_key uuid;
  v_dedupe public.admin_order_edit_idempotency%rowtype;
  v_order record;
  v_expected_status text;
  v_status text;
  v_items jsonb;
  v_items_eff jsonb := '[]'::jsonb;
  v_item jsonb;
  v_norm_item jsonb;
  v_index int;
  v_qty int;
  v_qty_general int;
  v_qty_venta int;
  v_price numeric;
  v_size text;
  v_variant_id uuid;
  v_is_special boolean;
  v_is_return boolean;
  v_admin_missing boolean;
  v_item_id uuid;
  v_item_ids uuid[] := array[]::uuid[];
  v_manual jsonb := '[]'::jsonb;
  v_manual_result jsonb;
  v_deductions jsonb := '[]'::jsonb;
  v_general uuid;
  v_venta uuid;
  v_deduct_result jsonb;
  v_notes jsonb;
  v_notes_patch jsonb;
  v_subtotal numeric := 0;
  v_shipping numeric := 0;
  v_discount numeric := 0;
  v_extras_amount numeric := 0;
  v_extras_percentage numeric := 0;
  v_total numeric := 0;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: p_idempotency_key es obligatorio'
      USING ERRCODE = '22023';
  END IF;

  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'rpc_admin_add_order_items_atomic: order_id inválido'
      USING ERRCODE = '22023';
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'rpc_admin_add_order_items_atomic: usuario no autenticado';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.admins a
    WHERE a.user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'rpc_admin_add_order_items_atomic: forbidden (solo admins)';
  END IF;

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: p_payload debe ser objeto jsonb'
      USING ERRCODE = '22023';
  END IF;

  v_hash := fyl_private.admin_order_payload_sha256(
    jsonb_build_object('order_id', p_order_id, 'payload', p_payload)
  );

  INSERT INTO public.admin_order_edit_idempotency (
    idempotency_key,
    admin_user_id,
    order_id,
    payload_hash,
    status
  )
  VALUES (
    p_idempotency_key,
    v_uid,
    p_order_id,
    v_hash,
    'pending'
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING idempotency_key INTO v_inserted_key;

  IF v_inserted_key IS NULL THEN
    SELECT *
    INTO v_dedupe
    FROM public.admin_order_edit_idempotency d
    WHERE d.idempotency_key = p_idempotency_key;

    IF NOT FOUND THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: idempotencia inconsistente';
    END IF;

    IF v_dedupe.admin_user_id IS DISTINCT FROM v_uid
       OR v_dedupe.order_id IS DISTINCT FROM p_order_id
    THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: idempotency key pertenece a otra operación';
    END IF;

    IF v_dedupe.payload_hash IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: IDEMPOTENCY_CONFLICT — misma clave con payload distinto'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_dedupe.status = 'success' THEN
      RETURN coalesce(v_dedupe.response_jsonb, '{}'::jsonb)
        || jsonb_build_object(
             'idempotency',
             jsonb_build_object('replay', true)
           );
    END IF;

    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: operación en curso; reintentá';
  END IF;

  SELECT
    o.id,
    o.status,
    o.customer_id,
    o.order_number,
    o.total_amount,
    o.notes
  INTO v_order
  FROM public.orders o
  WHERE o.id = p_order_id
  FOR UPDATE;

  IF v_order.id IS NULL THEN
    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: ORDER_NOT_FOUND — pedido inexistente'
      USING ERRCODE = 'P0001';
  END IF;

  v_status := lower(trim(coalesce(v_order.status, '')));
  v_expected_status := lower(
    trim(coalesce(p_payload->>'expected_status', ''))
  );

  IF v_expected_status <> '' AND v_expected_status IS DISTINCT FROM v_status THEN
    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: ORDER_STATE_CHANGED — esperado %, actual %',
      v_expected_status,
      v_status
      USING ERRCODE = 'P0001';
  END IF;

  -- Allowlist operativa: Activos / closing_soon / Cerrados / Enviados.
  -- cancelled/expired/stock_pending/devolución se rechazan.
  -- `sent` permitido para editar desde admin/sent-orders (350) sin reabrir.
  IF v_status NOT IN (
    'active',
    'closing_soon',
    'closed',
    'sent'
  ) THEN
    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: ORDER_STATE_BLOCKED — no se puede editar estado %',
      v_status
      USING ERRCODE = 'P0001';
  END IF;

  v_items := coalesce(p_payload->'items', '[]'::jsonb);
  v_notes_patch := p_payload->'notes_extras';
  IF jsonb_typeof(v_items) <> 'array' THEN
    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: items debe ser un array jsonb'
      USING ERRCODE = '22023';
  END IF;

  -- 423: permitir solo notes_extras (envío/descuento/extras) sin ítems nuevos.
  IF jsonb_array_length(v_items) = 0
     AND (v_notes_patch IS NULL OR jsonb_typeof(v_notes_patch) <> 'object')
  THEN
    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: hace falta items no vacío o notes_extras'
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(v_items) > 0 THEN
  SELECT w.id INTO v_general
  FROM public.warehouses w
  WHERE w.code = 'general'
  LIMIT 1;

  SELECT w.id INTO v_venta
  FROM public.warehouses w
  WHERE w.code = 'venta-publico'
  LIMIT 1;

  IF v_general IS NULL OR v_venta IS NULL THEN
    RAISE EXCEPTION
      'rpc_admin_add_order_items_atomic: warehouses general o venta-publico no encontrados';
  END IF;

  FOR v_index IN 0..jsonb_array_length(v_items) - 1 LOOP
    v_item := v_items->v_index;

    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: ítem % inválido',
        v_index + 1
        USING ERRCODE = '22023';
    END IF;

    v_qty := coalesce((v_item->>'quantity')::int, 0);
    IF v_qty <= 0 THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: quantity debe ser > 0 (ítem %)',
        v_index + 1
        USING ERRCODE = '22023';
    END IF;

    IF nullif(trim(coalesce(v_item->>'product_name', '')), '') IS NULL THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: product_name requerido (ítem %)',
        v_index + 1
        USING ERRCODE = '22023';
    END IF;

    BEGIN
      v_price := coalesce((v_item->>'price_snapshot')::numeric, 0);
    EXCEPTION
      WHEN invalid_text_representation THEN
        RAISE EXCEPTION
          'rpc_admin_add_order_items_atomic: price_snapshot inválido (ítem %)',
          v_index + 1
          USING ERRCODE = '22023';
    END;

    v_is_special := coalesce(
      (v_item->>'is_special_extra')::boolean,
      false
    );
    v_is_return := v_price < 0;
    v_size := fyl_private.normalize_size_admin_order(v_item->>'size');
    v_qty_general := coalesce((v_item->>'qty_from_general')::int, 0);
    v_qty_venta := coalesce((v_item->>'qty_from_venta')::int, 0);

    IF v_qty_general < 0 OR v_qty_venta < 0 THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: split negativo (ítem %)',
        v_index + 1
        USING ERRCODE = '22023';
    END IF;

    IF nullif(trim(coalesce(v_item->>'variant_id', '')), '') IS NULL THEN
      IF NOT v_is_special THEN
        RAISE EXCEPTION
          'rpc_admin_add_order_items_atomic: variant_id requerido salvo extra especial (ítem %)',
          v_index + 1
          USING ERRCODE = '22023';
      END IF;
      v_variant_id := NULL;
      v_qty_general := 0;
      v_qty_venta := 0;
      v_admin_missing := false;
      v_size := '';
    ELSE
      BEGIN
        v_variant_id := (trim(v_item->>'variant_id'))::uuid;
      EXCEPTION
        WHEN invalid_text_representation THEN
          RAISE EXCEPTION
            'rpc_admin_add_order_items_atomic: variant_id UUID inválido (ítem %)',
            v_index + 1
            USING ERRCODE = '22023';
      END;

      IF v_is_return THEN
        v_qty_general := 0;
        v_qty_venta := 0;
        v_admin_missing := false;
      ELSE
        v_admin_missing := coalesce(
          (v_item->>'admin_confirmed_missing')::boolean,
          false
        );

        IF v_size <> ''
           AND v_qty_general + v_qty_venta <> v_qty
        THEN
          v_admin_missing := true;
        END IF;
      END IF;
    END IF;

    IF lower(trim(coalesce(v_item->>'status', 'picked'))) NOT IN (
      'picked',
      'reserved',
      'waiting',
      'missing'
    ) THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: status de ítem inválido (ítem %)',
        v_index + 1
        USING ERRCODE = '22023';
    END IF;

    v_norm_item := v_item || jsonb_build_object(
      'variant_id', v_variant_id,
      'size', nullif(v_size, ''),
      'quantity', v_qty,
      'price_snapshot', v_price,
      'qty_from_general', v_qty_general,
      'qty_from_venta', v_qty_venta,
      'status', lower(trim(coalesce(v_item->>'status', 'picked'))),
      'admin_confirmed_missing', v_admin_missing,
      'is_special_extra', v_is_special
    );

    v_items_eff := v_items_eff || jsonb_build_array(v_norm_item);
  END LOOP;

  FOR v_index IN 0..jsonb_array_length(v_items_eff) - 1 LOOP
    v_item := v_items_eff->v_index;

    INSERT INTO public.order_items (
      order_id,
      variant_id,
      product_name,
      color,
      size,
      quantity,
      price_snapshot,
      imagen,
      status,
      admin_confirmed_missing
    )
    VALUES (
      p_order_id,
      nullif(v_item->>'variant_id', '')::uuid,
      trim(v_item->>'product_name'),
      nullif(v_item->>'color', ''),
      nullif(v_item->>'size', ''),
      (v_item->>'quantity')::int,
      (v_item->>'price_snapshot')::numeric,
      nullif(v_item->>'imagen', ''),
      v_item->>'status',
      coalesce((v_item->>'admin_confirmed_missing')::boolean, false)
    )
    RETURNING id INTO v_item_id;

    v_item_ids := array_append(v_item_ids, v_item_id);
  END LOOP;

  FOR v_index IN 0..jsonb_array_length(v_items_eff) - 1 LOOP
    v_item := v_items_eff->v_index;

    IF coalesce((v_item->>'admin_confirmed_missing')::boolean, false)
       AND coalesce((v_item->>'price_snapshot')::numeric, 0) >= 0
       AND nullif(v_item->>'variant_id', '') IS NOT NULL
       AND fyl_private.normalize_size_admin_order(v_item->>'size') <> ''
    THEN
      v_manual := v_manual || jsonb_build_array(
        jsonb_build_object(
          'variant_id', (v_item->>'variant_id')::uuid,
          'size', fyl_private.normalize_size_admin_order(v_item->>'size'),
          'warehouse_id', v_general,
          'qty', (v_item->>'quantity')::int,
          'order_item_id', v_item_ids[v_index + 1],
          'take_from_order_item_id', nullif(v_item->>'take_from_order_item_id', '')
        )
      );
    ELSIF coalesce((v_item->>'price_snapshot')::numeric, 0) >= 0
       AND fyl_private.admin_order_item_qualifies_deduction(v_item)
    THEN
      v_qty_general := coalesce((v_item->>'qty_from_general')::int, 0);
      v_qty_venta := coalesce((v_item->>'qty_from_venta')::int, 0);

      IF v_qty_general > 0 THEN
        v_deductions := v_deductions || jsonb_build_array(
          jsonb_build_object(
            'variant_id', (v_item->>'variant_id')::uuid,
            'size', fyl_private.normalize_size_admin_order(v_item->>'size'),
            'warehouse_id', v_general,
            'qty_to_deduct', v_qty_general,
            'order_item_id', v_item_ids[v_index + 1]
          )
        );
      END IF;

      IF v_qty_venta > 0 THEN
        v_deductions := v_deductions || jsonb_build_array(
          jsonb_build_object(
            'variant_id', (v_item->>'variant_id')::uuid,
            'size', fyl_private.normalize_size_admin_order(v_item->>'size'),
            'warehouse_id', v_venta,
            'qty_to_deduct', v_qty_venta,
            'order_item_id', v_item_ids[v_index + 1]
          )
        );
      END IF;
    END IF;
  END LOOP;

  IF jsonb_array_length(v_manual) > 0 THEN
    SELECT public.rpc_admin_manual_inject_and_deduct(
      v_manual,
      p_order_id
    )
    INTO v_manual_result;
  END IF;

  IF jsonb_array_length(v_deductions) > 0 THEN
    SELECT public.rpc_apply_order_stock_deduction(
      v_deductions,
      p_order_id,
      'order_edit'
    )
    INTO v_deduct_result;

    IF NOT coalesce((v_deduct_result->>'ok')::boolean, false) THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: descuento de stock sin confirmación';
    END IF;

    -- 166 descuenta stock y reserved_qty, pero no escribe OISS. Sin estas
    -- fuentes, cancelación/devolución posteriores no restauran el depósito
    -- correcto. Se insertan en la misma transacción, una por línea+depósito.
    FOR v_index IN 0..jsonb_array_length(v_deductions) - 1 LOOP
      INSERT INTO public.order_item_stock_sources (
        order_item_id,
        warehouse_id,
        qty
      )
      VALUES (
        (v_deductions->v_index->>'order_item_id')::uuid,
        (v_deductions->v_index->>'warehouse_id')::uuid,
        (v_deductions->v_index->>'qty_to_deduct')::int
      );
    END LOOP;
  END IF;

  END IF; -- items > 0

  BEGIN
    v_notes := coalesce(nullif(v_order.notes, '')::jsonb, '{}'::jsonb);
    IF jsonb_typeof(v_notes) <> 'object' THEN
      v_notes := '{}'::jsonb;
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      v_notes := '{}'::jsonb;
  END;

  v_notes_patch := p_payload->'notes_extras';
  IF v_notes_patch IS NOT NULL
     AND jsonb_typeof(v_notes_patch) = 'object'
  THEN
    v_notes := v_notes || v_notes_patch;
  END IF;

  IF nullif(trim(coalesce(v_notes->>'extras_label', '')), '') IS NULL THEN
    v_notes := v_notes - 'extras_label' - 'extras_name';
  END IF;

  -- 423: total canónico (líneas − promos 2x + extras de notes).
  BEGIN
    PERFORM coalesce(nullif(v_notes->>'shipping', '')::numeric, 0);
    PERFORM coalesce(nullif(v_notes->>'discount', '')::numeric, 0);
    PERFORM coalesce(nullif(v_notes->>'extras_amount', '')::numeric, 0);
    PERFORM coalesce(nullif(v_notes->>'extras_percentage', '')::numeric, 0);
  EXCEPTION
    WHEN invalid_text_representation THEN
      RAISE EXCEPTION
        'rpc_admin_add_order_items_atomic: valores extra inválidos'
        USING ERRCODE = '22023';
  END;

  v_total := public.fn_order_canonical_total(p_order_id, v_notes::text);

  UPDATE public.orders o
  SET
    -- Preservar closed/sent; solo normalizar active/closing_soon a active.
    status = CASE
      WHEN v_status IN ('active', 'closing_soon') THEN 'active'
      ELSE o.status
    END,
    total_amount = v_total,
    notes = v_notes::text,
    updated_at = now()
  WHERE o.id = p_order_id;

  v_result := jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'order_status', CASE
      WHEN v_status IN ('active', 'closing_soon') THEN 'active'
      ELSE v_order.status
    END,
    'total_amount', v_total,
    'inserted_items', (
      SELECT coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', oi.id,
            'variant_id', oi.variant_id,
            'size', oi.size,
            'quantity', oi.quantity,
            'admin_confirmed_missing', oi.admin_confirmed_missing
          )
          ORDER BY oi.created_at, oi.id
        ),
        '[]'::jsonb
      )
      FROM public.order_items oi
      WHERE oi.id = ANY(v_item_ids)
    ),
    'stock', jsonb_build_object(
      'manual_processed', jsonb_array_length(v_manual),
      'deduction_applied_items',
        CASE
          WHEN jsonb_array_length(v_deductions) > 0
            THEN coalesce((v_deduct_result->>'applied_items')::int, 0)
          ELSE 0
        END,
      'reservations_taken', coalesce(v_manual_result->'taken_from', '[]'::jsonb),
      'source', 'order_edit'
    ),
    'idempotency', jsonb_build_object('replay', false)
  );

  UPDATE public.admin_order_edit_idempotency d
  SET
    status = 'success',
    response_jsonb = v_result,
    completed_at = now()
  WHERE d.idempotency_key = p_idempotency_key;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_retract_unsent_customer_closed_notifications(p_order_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_count integer := 0;
BEGIN
  UPDATE public.admin_order_message_notifications
     SET dismissed_at = now()
   WHERE order_id = p_order_id
     AND kind IN (
       'customer_closed_cod',
       'customer_closed_transfer',
       'customer_closed_correo'
     )
     AND dismissed_at IS NULL
     AND copied_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    UPDATE public.orders
       SET closed_fulfillment_status = NULL
     WHERE id = p_order_id
       AND closed_fulfillment_status IN (
         'awaiting_customer_message',
         'awaiting_correo_cost'
       );
  END IF;

  RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.order_item_status_is_operacional(p_status text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT CASE lower(trim(coalesce(p_status, '')))
    WHEN 'cancelled' THEN false
    WHEN 'expired' THEN false
    WHEN 'reserved' THEN true
    WHEN 'waiting' THEN true
    WHEN 'picked' THEN true
    WHEN 'missing' THEN true
    ELSE true
  END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_remove_order_item_restore_stock(p_order_item_id uuid, p_restore_stock boolean DEFAULT true)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid;
  v_item public.order_items%rowtype;
  v_order_id uuid;
  v_st text;
  v_size_norm text;
  v_qty int;
  v_price numeric;
  v_line_total numeric;
  v_general_id uuid;
  v_product_id uuid;
  v_status text;
  v_src record;
  v_row record;
  v_before int;
  v_after int;
  v_found boolean;
  v_has_sources boolean;
  v_order_deleted boolean := false;
  v_match_id uuid;
  v_do_restore boolean;
  v_restored boolean := false;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'No autenticado';
  end if;
  if not exists (select 1 from public.admins where user_id = v_uid) then
    raise exception 'Solo administradores pueden quitar ítems con esta función';
  end if;

  select * into v_item from public.order_items where id = p_order_item_id for update;
  if not found then
    raise exception 'Ítem no encontrado';
  end if;

  v_order_id := v_item.order_id;
  if not exists (select 1 from public.orders where id = v_order_id) then
    raise exception 'Pedido no encontrado';
  end if;

  v_qty := greatest(coalesce(v_item.quantity, 0), 0);
  v_price := coalesce(v_item.price_snapshot, 0);
  v_line_total := coalesce(v_qty * v_price, 0);

  v_status := lower(trim(coalesce(v_item.status, '')));
  v_do_restore := coalesce(p_restore_stock, true);

  v_size_norm := trim(coalesce(v_item.size::text, ''));
  if v_size_norm = '' then
    v_size_norm := null;
  elsif v_size_norm ~ '^\d+(\.\d+)?$' then
    v_size_norm := split_part(v_size_norm, '.', 1);
  end if;

  select id into v_general_id from public.warehouses where code = 'general' limit 1;

  if v_item.variant_id is not null then
    select pv.product_id into v_product_id from public.product_variants pv where pv.id = v_item.variant_id;
    perform 1
    from public.product_variants pv
    where pv.id = v_item.variant_id
    for update;
  end if;

  select exists (
    select 1 from public.order_item_stock_sources s where s.order_item_id = p_order_item_id
  ) into v_has_sources;

  -- ---------- Reingreso por fuentes (solo si p_restore_stock) ----------
  if v_do_restore
     and v_item.variant_id is not null
     and v_size_norm is not null
     and v_has_sources
  then
    for v_src in
      select s.warehouse_id, s.qty
      from public.order_item_stock_sources s
      where s.order_item_id = p_order_item_id
    loop
      if coalesce(v_src.qty, 0) <= 0 then
        continue;
      end if;

      v_before := 0;
      v_found := false;
      for v_row in
        select vsws.id, vsws.size, vsws.stock_qty
        from public.variant_size_warehouse_stock vsws
        where vsws.variant_id = v_item.variant_id
          and vsws.warehouse_id = v_src.warehouse_id
      loop
        v_st := trim(coalesce(v_row.size::text, ''));
        if v_st = '' then
          v_st := null;
        elsif v_st ~ '^\d+(\.\d+)?$' then
          v_st := split_part(v_st, '.', 1);
        end if;
        if v_st is not distinct from v_size_norm then
          v_before := coalesce(v_row.stock_qty, 0);
          v_found := true;
          v_after := v_before + v_src.qty;
          update public.variant_size_warehouse_stock
          set stock_qty = v_after, updated_at = now()
          where id = v_row.id;
          if v_product_id is not null then
            perform public.log_stock_change(
              v_product_id,
              v_item.variant_id,
              v_size_norm,
              v_src.warehouse_id,
              'cancelacion_confirmada_reingreso',
              v_before,
              v_after,
              null,
              null,
              format(
                'Ítem quitado: stock vuelto al depósito. order_item=%s',
                p_order_item_id
              )
            );
          end if;
          v_restored := true;
          exit;
        end if;
      end loop;

      if not v_found then
        v_after := v_src.qty;
        insert into public.variant_size_warehouse_stock (variant_id, size, warehouse_id, stock_qty, updated_at)
        values (v_item.variant_id, v_size_norm, v_src.warehouse_id, v_after, now())
        on conflict (variant_id, size, warehouse_id)
        do update set
          stock_qty = public.variant_size_warehouse_stock.stock_qty + excluded.stock_qty,
          updated_at = now();
        if v_product_id is not null then
          perform public.log_stock_change(
            v_product_id,
            v_item.variant_id,
            v_size_norm,
            v_src.warehouse_id,
            'cancelacion_confirmada_reingreso',
            0,
            v_after,
            null,
            null,
            format(
              'Ítem quitado: alta de fila de talle + reingreso. order_item=%s',
              p_order_item_id
            )
          );
        end if;
        v_restored := true;
      end if;
    end loop;

  -- ---------- Admin eligió NO reingresar pese a tener fuentes ----------
  elsif (not v_do_restore)
     and v_item.variant_id is not null
     and v_size_norm is not null
     and v_has_sources
  then
    for v_src in
      select s.warehouse_id, s.qty
      from public.order_item_stock_sources s
      where s.order_item_id = p_order_item_id
    loop
      if coalesce(v_src.qty, 0) <= 0 then
        continue;
      end if;

      v_before := 0;
      select coalesce(vsws.stock_qty, 0)
      into v_before
      from public.variant_size_warehouse_stock vsws
      where vsws.variant_id = v_item.variant_id
        and vsws.warehouse_id = v_src.warehouse_id
        and trim(coalesce(vsws.size::text, '')) is not distinct from v_size_norm
      limit 1;

      if v_product_id is not null then
        perform public.log_stock_change(
          v_product_id,
          v_item.variant_id,
          v_size_norm,
          v_src.warehouse_id,
          'quitado_sin_reingreso',
          v_before,
          v_before,
          null,
          null,
          format(
            'Admin quitó ítem y eligió NO reingresar stock (había fuentes qty=%s). order_item=%s status=%s',
            v_src.qty,
            p_order_item_id,
            v_status
          )
        );
      end if;
    end loop;

  -- ---------- Sin fuentes: no reingresar a ciegas (342/356) ----------
  elsif v_item.variant_id is not null
     and v_size_norm is not null
     and not v_has_sources
     and v_status <> 'missing'
     and v_status in ('picked', 'reserved', 'waiting')
     and v_general_id is not null
  then
    v_before := 0;
    v_found := false;
    v_match_id := null;
    for v_row in
      select vsws.id, vsws.size, vsws.stock_qty
      from public.variant_size_warehouse_stock vsws
      where vsws.variant_id = v_item.variant_id
        and vsws.warehouse_id = v_general_id
    loop
      v_st := trim(coalesce(v_row.size::text, ''));
      if v_st = '' then
        v_st := null;
      elsif v_st ~ '^\d+(\.\d+)?$' then
        v_st := split_part(v_st, '.', 1);
      end if;
      if v_st is not distinct from v_size_norm then
        v_before := coalesce(v_row.stock_qty, 0);
        v_match_id := v_row.id;
        v_found := true;
        exit;
      end if;
    end loop;

    if v_product_id is not null then
      perform public.log_stock_change(
        v_product_id,
        v_item.variant_id,
        v_size_norm,
        v_general_id,
        'quitado_sin_reingreso',
        v_before,
        v_before,
        null,
        null,
        format(
          'Ítem quitado del pedido sin fuentes de stock: NO se reingresó automático. Verificar físico antes de cargar. status=%s order_item=%s',
          v_status,
          p_order_item_id
        )
      );
    end if;
  end if;

  if v_item.variant_id is not null
     and (v_has_sources or v_status in ('picked', 'reserved', 'waiting'))
  then
    update public.product_variants pv
    set reserved_qty = greatest(coalesce(pv.reserved_qty, 0) - v_qty, 0)
    where pv.id = v_item.variant_id;
  end if;

  delete from public.order_items where id = p_order_item_id;

  -- 356: missing ya estaba fuera del total; no restar de nuevo.
  if v_status <> 'missing' then
    update public.orders o
    set
      total_amount = greatest(coalesce(o.total_amount, 0) - v_line_total, 0),
      updated_at = now()
    where o.id = v_order_id;
  else
    update public.orders o
    set updated_at = now()
    where o.id = v_order_id;
  end if;

  if public.order_eligible_for_empty_deletion(v_order_id) then
    perform public.maint_try_delete_order_if_eligible(v_order_id, 'rpc_remove_order_item_restore_stock');
    v_order_deleted := true;
  end if;

  return json_build_object(
    'ok', true,
    'order_id', v_order_id,
    'order_deleted', v_order_deleted,
    'restored_stock', v_restored,
    'restore_requested', v_do_restore
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_split_order_item_unit_to_waiting_source(p_item_id uuid, p_qty integer, p_source_code text, p_checked_by uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_row public.order_items%rowtype;
  v_warehouse_id uuid;
  v_new_item_id uuid;
  v_source_count int;
  v_only_source_id uuid;
  v_only_source_qty int;
  v_source_total int;
  v_all_picked boolean;
begin
  if not exists (select 1 from public.admins where user_id = auth.uid()) then
    raise exception 'Solo administradores pueden usar esta función';
  end if;

  if p_source_code not in ('general', 'venta-publico') then
    raise exception 'Código de depósito inválido: %', p_source_code;
  end if;

  select id into v_warehouse_id from public.warehouses where code = p_source_code limit 1;
  if v_warehouse_id is null then
    raise exception 'Depósito no encontrado: %', p_source_code;
  end if;

  select * into v_row from public.order_items where id = p_item_id for update;
  if not found then
    raise exception 'Ítem no encontrado';
  end if;

  if p_qty is null or p_qty <= 0 then
    raise exception 'La cantidad a mover debe ser mayor a 0';
  end if;
  if p_qty > v_row.quantity then
    raise exception 'La cantidad (%) supera las unidades del ítem (%)', p_qty, v_row.quantity;
  end if;

  -- Caso simple: se mueve el ítem completo, no hace falta split.
  if p_qty = v_row.quantity then
    update public.order_items
       set status = 'waiting', checked_by = p_checked_by, checked_at = now()
     where id = p_item_id;

    delete from public.order_item_stock_sources where order_item_id = p_item_id;
    insert into public.order_item_stock_sources (order_item_id, warehouse_id, qty)
    values (p_item_id, v_warehouse_id, v_row.quantity);

    select public.has_all_items_picked(v_row.order_id) into v_all_picked;
    return json_build_object(
      'order_id', v_row.order_id,
      'all_items_picked', v_all_picked,
      'new_item_id', p_item_id,
      'split', false
    );
  end if;

  -- Split parcial: exigimos que TODO el stock trazado del ítem venga de un
  -- único depósito, para no tener que adivinar proporciones al restar.
  select count(distinct warehouse_id), coalesce(sum(greatest(qty, 0)), 0)
    into v_source_count, v_source_total
  from public.order_item_stock_sources
  where order_item_id = p_item_id;

  if v_source_count > 1 then
    raise exception 'El ítem tiene stock trazado en más de un depósito; no se puede mover automáticamente';
  end if;

  if v_source_total <> v_row.quantity then
    raise exception 'Inconsistencia en fuentes de stock del ítem %: quantity=%, sum(sources)=%',
      p_item_id, v_row.quantity, v_source_total;
  end if;

  select warehouse_id, qty into v_only_source_id, v_only_source_qty
  from public.order_item_stock_sources
  where order_item_id = p_item_id
  limit 1;

  insert into public.order_items (
    order_id, variant_id, product_name, color, size, quantity, price_snapshot, imagen,
    status, checked_by, checked_at
  ) values (
    v_row.order_id, v_row.variant_id, v_row.product_name, v_row.color, v_row.size,
    p_qty, v_row.price_snapshot, v_row.imagen,
    'waiting', p_checked_by, now()
  )
  returning id into v_new_item_id;

  insert into public.order_item_stock_sources (order_item_id, warehouse_id, qty)
  values (v_new_item_id, v_warehouse_id, p_qty);

  update public.order_items
     set quantity = v_row.quantity - p_qty
   where id = p_item_id;

  if v_only_source_id is not null then
    update public.order_item_stock_sources
       set qty = qty - p_qty
     where order_item_id = p_item_id and warehouse_id = v_only_source_id;

    delete from public.order_item_stock_sources
    where order_item_id = p_item_id and qty <= 0;
  end if;

  select public.has_all_items_picked(v_row.order_id) into v_all_picked;

  return json_build_object(
    'order_id', v_row.order_id,
    'all_items_picked', v_all_picked,
    'new_item_id', v_new_item_id,
    'split', true
  );
end;
$function$;

