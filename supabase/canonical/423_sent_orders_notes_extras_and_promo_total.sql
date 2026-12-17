-- 423_sent_orders_notes_extras_and_promo_total.sql
-- Fix sent-orders: permitir guardar solo envío/descuento/extras (sin ítems nuevos)
-- y recalcular total_amount con promos 2x (fn_order_canonical_total).
-- También incluye status sent en el trigger canónico de totales (377).
-- Rollback: 423_ROLLBACK_sent_orders_notes_extras_and_promo_total.sql
-- Apply prod solo con OK explícito.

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


COMMENT ON FUNCTION public.rpc_admin_add_order_items_atomic(uuid, jsonb, uuid) IS
  'canonical:423 — alta atómica de ítems o solo notes_extras; total con promos 2x (fn_order_canonical_total); sent editable.';

CREATE OR REPLACE FUNCTION public.trg_orders_total_exclude_missing()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_sum_incl numeric := 0;
  v_sum_excl numeric := 0;
  v_missing numeric := 0;
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;

  -- 423: también sent (edición/reimpresión desde admin/sent-orders).
  IF lower(trim(coalesce(NEW.status, ''))) IN ('active', 'closing_soon', 'closed', 'sent') THEN
    NEW.total_amount := public.fn_order_canonical_total(NEW.id, NEW.notes);
    RETURN NEW;
  END IF;

  IF NEW.total_amount IS NOT DISTINCT FROM OLD.total_amount THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(sum(oi.quantity * coalesce(oi.price_snapshot, 0)), 0)
  INTO v_sum_incl
  FROM public.order_items oi
  WHERE oi.order_id = NEW.id
    AND lower(trim(coalesce(oi.status, ''))) <> 'cancelled';

  SELECT coalesce(sum(oi.quantity * coalesce(oi.price_snapshot, 0)), 0)
  INTO v_sum_excl
  FROM public.order_items oi
  WHERE oi.order_id = NEW.id
    AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'missing');

  v_missing := v_sum_incl - v_sum_excl;
  IF v_missing <= 0 THEN
    RETURN NEW;
  END IF;

  IF abs(coalesce(NEW.total_amount, 0) - v_sum_excl) < 0.02 THEN
    RETURN NEW;
  END IF;

  IF abs(coalesce(NEW.total_amount, 0) - v_sum_incl) < 0.02
     OR coalesce(NEW.total_amount, 0) > (v_sum_excl + 0.02) THEN
    NEW.total_amount := greatest(0, coalesce(NEW.total_amount, 0) - v_missing);
  END IF;

  RETURN NEW;
END;
$function$;
