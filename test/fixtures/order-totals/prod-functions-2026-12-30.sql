-- Definiciones desplegadas en fyl-core (dtfznewwvsadkorxwzft), leídas con
-- pg_get_functiondef el 2026-12-30 (solo lectura). Las usa
-- test/order-total-sync.pglite.test.mjs. No aplicar: es un fixture.

-- ---------- fn_order_floor_ten ----------
CREATE OR REPLACE FUNCTION public.fn_order_floor_ten(p_amount numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN coalesce(p_amount, 0) <= 0 THEN 0
    ELSE floor(p_amount / 10) * 10
  END;
$function$
;

-- ---------- fn_order_notes_extras_total ----------
CREATE OR REPLACE FUNCTION public.fn_order_notes_extras_total(p_notes text, p_subtotal numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_notes jsonb;
  v_shipping numeric := 0;
  v_discount numeric := 0;
  v_extras numeric := 0;
  v_pct numeric := 0;
  v_num_re constant text := '^\s*-?\d+(\.\d+)?\s*$';
BEGIN
  IF p_notes IS NULL OR NOT (p_notes IS JSON OBJECT) THEN
    RETURN 0;
  END IF;
  v_notes := p_notes::jsonb;

  IF coalesce(v_notes->>'shipping', v_notes->>'shipping_cost', '') ~ v_num_re THEN
    v_shipping := greatest(0, coalesce(v_notes->>'shipping', v_notes->>'shipping_cost')::numeric);
  END IF;
  IF coalesce(v_notes->>'discount', '') ~ v_num_re THEN
    v_discount := greatest(0, (v_notes->>'discount')::numeric);
  END IF;
  IF coalesce(v_notes->>'extras_amount', v_notes->>'extras', '') ~ v_num_re THEN
    v_extras := greatest(0, coalesce(v_notes->>'extras_amount', v_notes->>'extras')::numeric);
  END IF;
  IF coalesce(v_notes->>'extras_percentage', '') ~ v_num_re THEN
    v_pct := greatest(0, (v_notes->>'extras_percentage')::numeric);
  END IF;

  RETURN v_shipping - v_discount + v_extras
    + CASE WHEN v_pct > 0 THEN coalesce(p_subtotal, 0) * v_pct / 100 ELSE 0 END;
END;
$function$
;

-- ---------- fn_order_promo_discount ----------
CREATE OR REPLACE FUNCTION public.fn_order_promo_discount(p_order_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_ids uuid[];
  v_variants uuid[];
  v_remaining numeric[];
  v_prices numeric[];
  v_loaded date[];
  v_n integer;
  v_i integer;
  v_promo record;
  v_qty numeric;
  v_pairs integer;
  v_to_cover numeric;
  v_take numeric;
  v_covered numeric;
  v_promo_price numeric;
  v_discount numeric := 0;
  v_eligible boolean;
BEGIN
  SELECT
    array_agg(oi.id ORDER BY oi.created_at, oi.id),
    array_agg(oi.variant_id ORDER BY oi.created_at, oi.id),
    array_agg(oi.quantity::numeric ORDER BY oi.created_at, oi.id),
    array_agg(oi.price_snapshot::numeric ORDER BY oi.created_at, oi.id),
    array_agg((oi.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date ORDER BY oi.created_at, oi.id)
  INTO v_ids, v_variants, v_remaining, v_prices, v_loaded
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND oi.variant_id IS NOT NULL
    AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'expired', 'missing')
    AND coalesce(oi.price_snapshot, 0) > 0
    AND coalesce(oi.quantity, 0) > 0;

  IF v_ids IS NULL THEN
    RETURN 0;
  END IF;

  v_n := coalesce(array_length(v_ids, 1), 0);

  FOR v_promo IN
    SELECT pr.id, pr.promo_type, pr.fixed_amount, pr.start_date, pr.end_date
    FROM public.promotions pr
    WHERE pr.status = 'active'
      AND pr.promo_type IN ('2x1', '2xMonto')
      AND (pr.promo_type <> '2xMonto' OR coalesce(pr.fixed_amount, 0) > 0)
    ORDER BY pr.start_date, pr.id
  LOOP
    v_qty := 0;
    FOR v_i IN 1..v_n LOOP
      IF v_remaining[v_i] > 0
         AND v_loaded[v_i] BETWEEN v_promo.start_date AND v_promo.end_date
         AND EXISTS (
           SELECT 1
           FROM public.promotion_items pi
           JOIN public.product_variants pv
             ON pi.variant_id = pv.id
             OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
           WHERE pi.promotion_id = v_promo.id
             AND pv.id = v_variants[v_i]
         )
      THEN
        v_qty := v_qty + v_remaining[v_i];
      END IF;
    END LOOP;

    v_pairs := floor(v_qty / 2)::integer;
    IF v_pairs < 1 THEN
      CONTINUE;
    END IF;

    v_to_cover := v_pairs * 2;
    v_covered := 0;
    FOR v_i IN 1..v_n LOOP
      EXIT WHEN v_to_cover <= 0;
      IF v_remaining[v_i] <= 0
         OR v_loaded[v_i] < v_promo.start_date
         OR v_loaded[v_i] > v_promo.end_date
      THEN
        CONTINUE;
      END IF;

      SELECT EXISTS (
        SELECT 1
        FROM public.promotion_items pi
        JOIN public.product_variants pv
          ON pi.variant_id = pv.id
          OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
        WHERE pi.promotion_id = v_promo.id
          AND pv.id = v_variants[v_i]
      ) INTO v_eligible;

      IF NOT v_eligible THEN
        CONTINUE;
      END IF;

      v_take := least(v_remaining[v_i], v_to_cover);
      v_covered := v_covered + v_take * v_prices[v_i];
      v_remaining[v_i] := v_remaining[v_i] - v_take;
      v_to_cover := v_to_cover - v_take;
    END LOOP;

    IF v_to_cover > 0 THEN
      CONTINUE;
    END IF;

    IF v_promo.promo_type = '2x1' THEN
      v_promo_price := round(v_covered / 2);
    ELSE
      v_promo_price := round(v_pairs * v_promo.fixed_amount);
    END IF;

    v_discount := v_discount + greatest(0, v_covered - v_promo_price);
  END LOOP;

  RETURN greatest(0, round(v_discount, 2));
END;
$function$
;

-- ---------- fn_order_canonical_total ----------
CREATE OR REPLACE FUNCTION public.fn_order_canonical_total(p_order_id uuid, p_notes text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_products numeric;
BEGIN
  SELECT coalesce(sum(oi.quantity * coalesce(oi.price_snapshot, 0)), 0)
  INTO v_products
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'expired', 'missing');

  v_products := v_products - public.fn_order_promo_discount(p_order_id);

  RETURN public.fn_order_floor_ten(
    v_products + public.fn_order_notes_extras_total(p_notes, v_products)
  );
END;
$function$
;

-- ---------- trg_orders_total_exclude_missing ----------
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
$function$
;

-- ---------- trg_order_item_missing_adjust_total ----------
CREATE OR REPLACE FUNCTION public.trg_order_item_missing_adjust_total()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_old text;
  v_new text;
  v_line numeric := 0;
  v_order_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new := lower(trim(coalesce(NEW.status, '')));
    IF v_new = 'missing' THEN
      v_line := coalesce(NEW.quantity, 0)::numeric * coalesce(NEW.price_snapshot, 0);
      v_order_id := NEW.order_id;
      IF v_line > 0 AND v_order_id IS NOT NULL THEN
        UPDATE public.orders
        SET total_amount = greatest(coalesce(total_amount, 0) - v_line, 0),
            updated_at = now()
        WHERE id = v_order_id;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_old := lower(trim(coalesce(OLD.status, '')));
    v_new := lower(trim(coalesce(NEW.status, '')));
    v_order_id := NEW.order_id;

    IF v_new = 'missing' AND v_old IS DISTINCT FROM 'missing' THEN
      v_line := coalesce(NEW.quantity, 0)::numeric * coalesce(NEW.price_snapshot, 0);
      IF v_line > 0 AND v_order_id IS NOT NULL THEN
        UPDATE public.orders
        SET total_amount = greatest(coalesce(total_amount, 0) - v_line, 0),
            updated_at = now()
        WHERE id = v_order_id;
      END IF;
      RETURN NEW;
    END IF;

    IF v_old = 'missing'
       AND v_new IS DISTINCT FROM 'missing'
       AND v_new <> 'cancelled'
    THEN
      v_line := coalesce(NEW.quantity, 0)::numeric * coalesce(NEW.price_snapshot, 0);
      IF v_line > 0 AND v_order_id IS NOT NULL THEN
        UPDATE public.orders
        SET total_amount = coalesce(total_amount, 0) + v_line,
            updated_at = now()
        WHERE id = v_order_id;
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$
;

-- ---------- fn_orders_exclude_missing_from_total ----------
CREATE OR REPLACE FUNCTION public.fn_orders_exclude_missing_from_total(p_order_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_total numeric := 0;
  v_sum_incl numeric := 0;
  v_sum_excl numeric := 0;
  v_missing numeric := 0;
  v_new numeric := 0;
BEGIN
  SELECT coalesce(o.total_amount, 0)
  INTO v_total
  FROM public.orders o
  WHERE o.id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado';
  END IF;

  SELECT coalesce(sum(oi.quantity * coalesce(oi.price_snapshot, 0)), 0)
  INTO v_sum_incl
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND lower(trim(coalesce(oi.status, ''))) <> 'cancelled';

  SELECT coalesce(sum(oi.quantity * coalesce(oi.price_snapshot, 0)), 0)
  INTO v_sum_excl
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'missing');

  v_missing := v_sum_incl - v_sum_excl;
  IF v_missing <= 0 THEN
    RETURN v_total;
  END IF;

  IF abs(v_total - v_sum_excl) < 0.02 THEN
    RETURN v_total;
  END IF;

  IF abs(v_total - v_sum_incl) < 0.02 OR v_total > (v_sum_excl + 0.02) THEN
    v_new := greatest(0, v_total - v_missing);
    UPDATE public.orders
    SET total_amount = v_new,
        updated_at = now()
    WHERE id = p_order_id;
    RETURN v_new;
  END IF;

  RETURN v_total;
END;
$function$
;

-- ---------- rpc_cancel_order_item ----------
CREATE OR REPLACE FUNCTION public.rpc_cancel_order_item(p_item_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item record;
  v_item_status text;
  v_variant_id uuid;
  v_quantity int;
  v_was_picked boolean := false;
  v_warehouse_id uuid;
  v_warehouse_general_id uuid;
  v_warehouse_venta_id uuid;
  v_size_normalized text;
  v_has_sources boolean := false;
  v_src record;
begin
  select
    oi.id,
    oi.order_id,
    oi.variant_id,
    oi.quantity,
    oi.product_name,
    oi.color,
    oi.size,
    oi.price_snapshot,
    oi.status,
    o.id as order_id_full,
    o.order_number,
    o.customer_id,
    c.full_name as customer_name,
    c.customer_number
  into v_item
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  left join public.customers c on c.id = o.customer_id
  where oi.id = p_item_id
  for update of oi;

  if v_item.id is null then
    raise exception 'Item no encontrado';
  end if;

  if v_item.customer_id != auth.uid() then
    if not exists (select 1 from public.admins where user_id = auth.uid()) then
      raise exception 'No tienes permiso para cancelar este item';
    end if;
  end if;

  v_item_status := v_item.status;
  v_variant_id := v_item.variant_id;
  v_quantity := greatest(0, coalesce(v_item.quantity, 0)::int);
  v_was_picked := (v_item_status = 'picked');

  if v_item_status = 'cancelled' then
    raise exception 'Item ya cancelado';
  end if;

  if v_quantity <= 0 then
    raise exception 'Item sin unidades cancelables';
  end if;

  if v_variant_id is not null then
    perform 1
    from public.product_variants pv
    where pv.id = v_variant_id
    for update;
  end if;

  if v_was_picked then
    insert into public.admin_notifications (
      order_id, order_number, item_id, product_name, color, size, quantity,
      customer_name, customer_number, notification_type, message
    ) values (
      v_item.order_id_full,
      v_item.order_number,
      p_item_id,
      v_item.product_name,
      v_item.color,
      v_item.size,
      v_quantity,
      v_item.customer_name,
      v_item.customer_number,
      'item_cancelled',
      format(
        'El cliente %s (Nº %s) canceló el producto "%s" (Color: %s, Talle: %s, Cantidad: %s) del pedido #%s que ya estaba apartado.',
        coalesce(v_item.customer_name, 'Cliente'),
        coalesce(v_item.customer_number, '-'),
        coalesce(v_item.product_name, 'Producto'),
        coalesce(v_item.color, '-'),
        coalesce(v_item.size, '-'),
        v_quantity,
        coalesce(v_item.order_number, 'Sin número')
      )
    );
  end if;

  if v_variant_id is not null and v_quantity > 0 and v_item_status in ('reserved', 'waiting') then
    select id into v_warehouse_general_id from public.warehouses where code = 'general' limit 1;
    select id into v_warehouse_venta_id from public.warehouses where code = 'venta-publico' limit 1;

    select exists (
      select 1
      from public.order_item_stock_sources s
      where s.order_item_id = p_item_id
    ) into v_has_sources;

    if v_has_sources then
      for v_src in
        select s.id, s.warehouse_id, greatest(coalesce(s.qty, 0), 0) as qty
        from public.order_item_stock_sources s
        where s.order_item_id = p_item_id
        order by s.warehouse_id, s.id
      loop
        if coalesce(v_src.qty, 0) <= 0 then
          continue;
        end if;

        v_size_normalized := trim(coalesce(v_item.size::text, ''));
        if v_size_normalized ~ '^\d+(\.\d+)?$' then
          v_size_normalized := split_part(v_size_normalized, '.', 1);
        end if;

        if v_size_normalized <> '' then
          insert into public.variant_size_warehouse_stock (variant_id, warehouse_id, size, stock_qty)
          values (v_variant_id, v_src.warehouse_id, v_size_normalized, 0)
          on conflict (variant_id, warehouse_id, size) do nothing;

          perform 1
          from public.variant_size_warehouse_stock
          where variant_id = v_variant_id
            and trim(coalesce(size, '')) = v_size_normalized
            and warehouse_id = v_src.warehouse_id
          for update;

          update public.variant_size_warehouse_stock
          set stock_qty = stock_qty + v_src.qty,
              updated_at = now()
          where variant_id = v_variant_id
            and trim(coalesce(size, '')) = v_size_normalized
            and warehouse_id = v_src.warehouse_id;
        else
          insert into public.variant_warehouse_stock (variant_id, warehouse_id, stock_qty)
          values (v_variant_id, v_src.warehouse_id, v_src.qty)
          on conflict (variant_id, warehouse_id)
          do update set stock_qty = variant_warehouse_stock.stock_qty + v_src.qty, updated_at = now();
        end if;
      end loop;

      delete from public.order_item_stock_sources
      where order_item_id = p_item_id;
    else
      v_warehouse_id := case
        when v_item_status = 'waiting' then v_warehouse_venta_id
        else v_warehouse_general_id
      end;

      if v_warehouse_id is not null then
        v_size_normalized := trim(coalesce(v_item.size::text, ''));
        if v_size_normalized ~ '^\d+(\.\d+)?$' then
          v_size_normalized := split_part(v_size_normalized, '.', 1);
        end if;

        if v_size_normalized <> '' then
          insert into public.variant_size_warehouse_stock (variant_id, warehouse_id, size, stock_qty)
          values (v_variant_id, v_warehouse_id, v_size_normalized, 0)
          on conflict (variant_id, warehouse_id, size) do nothing;

          perform 1
          from public.variant_size_warehouse_stock
          where variant_id = v_variant_id
            and trim(coalesce(size, '')) = v_size_normalized
            and warehouse_id = v_warehouse_id
          for update;

          update public.variant_size_warehouse_stock
          set stock_qty = stock_qty + v_quantity,
              updated_at = now()
          where variant_id = v_variant_id
            and trim(coalesce(size, '')) = v_size_normalized
            and warehouse_id = v_warehouse_id;
        else
          insert into public.variant_warehouse_stock (variant_id, warehouse_id, stock_qty)
          values (v_variant_id, v_warehouse_id, v_quantity)
          on conflict (variant_id, warehouse_id)
          do update set stock_qty = variant_warehouse_stock.stock_qty + v_quantity, updated_at = now();
        end if;
      end if;
    end if;

    update public.product_variants
    set reserved_qty = greatest(reserved_qty - v_quantity, 0)
    where id = v_variant_id;
  end if;

  -- 359: si venía de missing, 356 ya restó la línea del total — no restar otra vez.
  if v_item_status is distinct from 'missing' then
    update public.orders
    set total_amount = greatest(
      coalesce(total_amount, 0) - (coalesce(v_item.price_snapshot, 0) * v_quantity),
      0
    ),
    updated_at = now()
    where id = v_item.order_id_full;
  end if;

  update public.order_items
  set status = 'cancelled',
      admin_confirmed_missing = (admin_confirmed_missing or v_item_status = 'missing'),
      updated_at = now()
  where id = p_item_id;

  return json_build_object(
    'item_id', p_item_id,
    'order_id', v_item.order_id_full,
    'was_picked', v_was_picked,
    'notification_created', v_was_picked,
    'applied', true,
    'idempotent_noop', false
  );
end;
$function$
;

-- ---------- rpc_cancel_order_item_units ----------
CREATE OR REPLACE FUNCTION public.rpc_cancel_order_item_units(p_item_id uuid, p_units integer)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item record;
  v_item_status text;
  v_variant_id uuid;
  v_quantity int;
  v_cancel_qty int;
  v_was_picked boolean := false;
  v_warehouse_id uuid;
  v_warehouse_general_id uuid;
  v_warehouse_venta_id uuid;
  v_size_normalized text;
  v_has_sources boolean := false;
  v_src record;
  v_restore_qty int;
  v_remaining_qty int;
  v_has_size_model boolean := false;
begin
  select
    oi.id,
    oi.order_id,
    oi.variant_id,
    oi.quantity,
    oi.product_name,
    oi.color,
    oi.size,
    oi.price_snapshot,
    oi.status,
    oi.imagen,
    o.id as order_id_full,
    o.order_number,
    o.customer_id,
    c.full_name as customer_name,
    c.customer_number
  into v_item
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  left join public.customers c on c.id = o.customer_id
  where oi.id = p_item_id
  for update of oi;

  if v_item.id is null then
    raise exception 'Item no encontrado';
  end if;

  if v_item.customer_id != auth.uid() then
    if not exists (select 1 from public.admins where user_id = auth.uid()) then
      raise exception 'No tienes permiso para cancelar este item';
    end if;
  end if;

  v_item_status := v_item.status;
  v_variant_id := v_item.variant_id;
  v_quantity := greatest(0, coalesce(v_item.quantity, 0)::int);
  v_was_picked := (v_item_status = 'picked');

  if v_item_status = 'cancelled' then
    raise exception 'Item ya cancelado';
  end if;

  if v_quantity <= 0 then
    raise exception 'Item sin unidades cancelables';
  end if;

  if coalesce(p_units, 0) <= 0 then
    return json_build_object(
      'item_id', p_item_id,
      'order_id', v_item.order_id_full,
      'cancelled_units', 0,
      'was_picked', v_was_picked,
      'cancelled_entire_line', false,
      'applied', false,
      'reason', 'invalid_units',
      'idempotent_noop', true
    );
  end if;

  v_cancel_qty := least(p_units, v_quantity);
  if v_cancel_qty <= 0 then
    return json_build_object(
      'item_id', p_item_id,
      'order_id', v_item.order_id_full,
      'cancelled_units', 0,
      'was_picked', v_was_picked,
      'cancelled_entire_line', false,
      'applied', false,
      'reason', 'invalid_units',
      'idempotent_noop', true
    );
  end if;

  if v_variant_id is not null then
    perform 1
    from public.product_variants pv
    where pv.id = v_variant_id
    for update;
  end if;

  -- Notificación al admin si estaba apartado (con cantidad parcial si aplica)
  if v_was_picked and v_cancel_qty > 0 then
    insert into public.admin_notifications (
      order_id, order_number, item_id, product_name, color, size, quantity,
      customer_name, customer_number, notification_type, message
    ) values (
      v_item.order_id_full,
      v_item.order_number,
      p_item_id,
      v_item.product_name,
      v_item.color,
      v_item.size,
      v_cancel_qty,
      v_item.customer_name,
      v_item.customer_number,
      'item_cancelled',
      format(
        'El cliente %s (Nº %s) canceló %s unidad(es) del producto "%s" (Color: %s, Talle: %s) del pedido #%s que ya estaba apartado.',
        coalesce(v_item.customer_name, 'Cliente'),
        coalesce(v_item.customer_number, '-'),
        v_cancel_qty,
        coalesce(v_item.product_name, 'Producto'),
        coalesce(v_item.color, '-'),
        coalesce(v_item.size, '-'),
        coalesce(v_item.order_number, 'Sin número')
      )
    );
  end if;

  -- Devolver stock SOLO si el item estaba en reserved o waiting.
  -- Si estaba en picked, el stock NO vuelve automáticamente: queda pendiente
  -- para que el admin lo confirme via rpc_remove_order_item_restore_stock.
  if v_variant_id is not null and v_cancel_qty > 0 and v_item_status in ('reserved', 'waiting') then
    select id into v_warehouse_general_id from public.warehouses where code = 'general' limit 1;
    select id into v_warehouse_venta_id from public.warehouses where code = 'venta-publico' limit 1;

    select exists (
      select 1
      from public.order_item_stock_sources s
      where s.order_item_id = p_item_id
    ) into v_has_sources;

    if v_has_sources then
      v_remaining_qty := v_cancel_qty;
      for v_src in
        select s.id, s.warehouse_id, greatest(coalesce(s.qty, 0), 0) as qty
        from public.order_item_stock_sources s
        where s.order_item_id = p_item_id
        order by s.warehouse_id, s.id
      loop
        exit when v_remaining_qty <= 0;
        if coalesce(v_src.qty, 0) <= 0 then
          continue;
        end if;

        v_restore_qty := least(v_remaining_qty, v_src.qty);
        if v_restore_qty <= 0 then
          continue;
        end if;

        v_size_normalized := trim(coalesce(v_item.size::text, ''));
        if v_size_normalized ~ '^\d+(\.\d+)?$' then
          v_size_normalized := split_part(v_size_normalized, '.', 1);
        end if;

        if v_size_normalized <> '' then
          insert into public.variant_size_warehouse_stock (variant_id, warehouse_id, size, stock_qty)
          values (v_variant_id, v_src.warehouse_id, v_size_normalized, 0)
          on conflict (variant_id, warehouse_id, size) do nothing;

          perform 1
          from public.variant_size_warehouse_stock
          where variant_id = v_variant_id
            and trim(coalesce(size, '')) = v_size_normalized
            and warehouse_id = v_src.warehouse_id
          for update;

          update public.variant_size_warehouse_stock
          set stock_qty = stock_qty + v_restore_qty,
              updated_at = now()
          where variant_id = v_variant_id
            and trim(coalesce(size, '')) = v_size_normalized
            and warehouse_id = v_src.warehouse_id;
        else
          select (
            exists (
              select 1
              from public.variant_size_warehouse_stock
              where variant_id = v_variant_id
              limit 1
            )
            or exists (
              select 1
              from public.variant_sizes
              where variant_id = v_variant_id
                and trim(coalesce(size, '')) <> ''
              limit 1
            )
          )
          into v_has_size_model;

          if coalesce(v_has_size_model, false) then
            raise exception 'La variante % usa talles. No se puede restaurar stock sin size.', v_variant_id;
          end if;

          insert into public.variant_warehouse_stock (variant_id, warehouse_id, stock_qty)
          values (v_variant_id, v_src.warehouse_id, v_restore_qty)
          on conflict (variant_id, warehouse_id)
          do update set stock_qty = variant_warehouse_stock.stock_qty + v_restore_qty, updated_at = now();
        end if;

        if v_restore_qty >= v_src.qty then
          delete from public.order_item_stock_sources
          where id = v_src.id;
        else
          update public.order_item_stock_sources
          set qty = qty - v_restore_qty
          where id = v_src.id;
        end if;

        v_remaining_qty := v_remaining_qty - v_restore_qty;
      end loop;

      -- Si quedan unidades sin traza, aplicar fallback por estado.
      if v_remaining_qty > 0 then
        v_warehouse_id := case
          when v_item_status = 'waiting' then v_warehouse_venta_id
          else v_warehouse_general_id
        end;
        if v_warehouse_id is not null then
          v_size_normalized := trim(coalesce(v_item.size::text, ''));
          if v_size_normalized ~ '^\d+(\.\d+)?$' then
            v_size_normalized := split_part(v_size_normalized, '.', 1);
          end if;

          if v_size_normalized <> '' then
            insert into public.variant_size_warehouse_stock (variant_id, warehouse_id, size, stock_qty)
            values (v_variant_id, v_warehouse_id, v_size_normalized, 0)
            on conflict (variant_id, warehouse_id, size) do nothing;

            perform 1
            from public.variant_size_warehouse_stock
            where variant_id = v_variant_id
              and trim(coalesce(size, '')) = v_size_normalized
              and warehouse_id = v_warehouse_id
            for update;

            update public.variant_size_warehouse_stock
            set stock_qty = stock_qty + v_remaining_qty,
                updated_at = now()
            where variant_id = v_variant_id
              and trim(coalesce(size, '')) = v_size_normalized
              and warehouse_id = v_warehouse_id;
          else
            select (
              exists (
                select 1
                from public.variant_size_warehouse_stock
                where variant_id = v_variant_id
                limit 1
              )
              or exists (
                select 1
                from public.variant_sizes
                where variant_id = v_variant_id
                  and trim(coalesce(size, '')) <> ''
                limit 1
              )
            )
            into v_has_size_model;

            if coalesce(v_has_size_model, false) then
              raise exception 'La variante % usa talles. No se puede restaurar stock sin size.', v_variant_id;
            end if;

            insert into public.variant_warehouse_stock (variant_id, warehouse_id, stock_qty)
            values (v_variant_id, v_warehouse_id, v_remaining_qty)
            on conflict (variant_id, warehouse_id)
            do update set stock_qty = variant_warehouse_stock.stock_qty + v_remaining_qty, updated_at = now();
          end if;
        end if;
      end if;
    else
      -- Fallback sin trazas: waiting vuelve a venta-publico; reserved vuelve a general.
      v_warehouse_id := case
        when v_item_status = 'waiting' then v_warehouse_venta_id
        else v_warehouse_general_id
      end;

      if v_warehouse_id is not null then
        v_size_normalized := trim(coalesce(v_item.size::text, ''));
        if v_size_normalized ~ '^\d+(\.\d+)?$' then
          v_size_normalized := split_part(v_size_normalized, '.', 1);
        end if;

        if v_size_normalized <> '' then
          insert into public.variant_size_warehouse_stock (variant_id, warehouse_id, size, stock_qty)
          values (v_variant_id, v_warehouse_id, v_size_normalized, 0)
          on conflict (variant_id, warehouse_id, size) do nothing;

          perform 1
          from public.variant_size_warehouse_stock
          where variant_id = v_variant_id
            and trim(coalesce(size, '')) = v_size_normalized
            and warehouse_id = v_warehouse_id
          for update;

          update public.variant_size_warehouse_stock
          set stock_qty = stock_qty + v_cancel_qty,
              updated_at = now()
          where variant_id = v_variant_id
            and trim(coalesce(size, '')) = v_size_normalized
            and warehouse_id = v_warehouse_id;
        else
          select (
            exists (
              select 1
              from public.variant_size_warehouse_stock
              where variant_id = v_variant_id
              limit 1
            )
            or exists (
              select 1
              from public.variant_sizes
              where variant_id = v_variant_id
                and trim(coalesce(size, '')) <> ''
              limit 1
            )
          )
          into v_has_size_model;

          if coalesce(v_has_size_model, false) then
            raise exception 'La variante % usa talles. No se puede restaurar stock sin size.', v_variant_id;
          end if;

          insert into public.variant_warehouse_stock (variant_id, warehouse_id, stock_qty)
          values (v_variant_id, v_warehouse_id, v_cancel_qty)
          on conflict (variant_id, warehouse_id)
          do update set stock_qty = variant_warehouse_stock.stock_qty + v_cancel_qty, updated_at = now();
        end if;
      end if;
    end if;

    update public.product_variants
    set reserved_qty = greatest(reserved_qty - v_cancel_qty, 0)
    where id = v_variant_id;
  end if;

  -- 359: si venía de missing, 356 ya restó — no restar otra vez (también parcial).
  if v_item_status is distinct from 'missing' then
    update public.orders
    set total_amount = greatest(
      coalesce(total_amount, 0) - (coalesce(v_item.price_snapshot, 0) * v_cancel_qty),
      0
    ),
    updated_at = now()
    where id = v_item.order_id_full;
  end if;

  -- Reducir quantity o cancelar la línea
  if v_cancel_qty >= v_quantity then
    update public.order_items
    set status = 'cancelled',
        admin_confirmed_missing = (admin_confirmed_missing or v_item_status = 'missing'),
        updated_at = now()
    where id = p_item_id;
  else
    update public.order_items
    set quantity = greatest(coalesce(quantity, 0) - v_cancel_qty, 0),
        updated_at = now()
    where id = p_item_id;

    -- Si el ítem estaba apartado (picked), insertar fila cancelada para que
    -- el admin la vea en la columna Cancelados y pueda quitarla físicamente.
    if v_was_picked then
      insert into public.order_items (
        order_id, variant_id, product_name, color, size,
        quantity, price_snapshot, imagen, status
      ) values (
        v_item.order_id_full, v_variant_id, v_item.product_name,
        v_item.color, v_item.size, v_cancel_qty, v_item.price_snapshot,
        v_item.imagen, 'cancelled'
      );
    end if;

    -- Si estaba "missing", igual que arriba: la porción cancelada tampoco
    -- necesita confirmación de devolución, se deja registrada por separado.
    if v_item_status = 'missing' then
      insert into public.order_items (
        order_id, variant_id, product_name, color, size,
        quantity, price_snapshot, imagen, status, admin_confirmed_missing
      ) values (
        v_item.order_id_full, v_variant_id, v_item.product_name,
        v_item.color, v_item.size, v_cancel_qty, v_item.price_snapshot,
        v_item.imagen, 'cancelled', true
      );
    end if;
  end if;

  return json_build_object(
    'item_id', p_item_id,
    'order_id', v_item.order_id_full,
    'cancelled_units', v_cancel_qty,
    'was_picked', v_was_picked,
    'cancelled_entire_line', (v_cancel_qty >= v_quantity),
    'applied', true,
    'reason', null,
    'idempotent_noop', false
  );
end;
$function$
;

-- ---------- rpc_split_order_item_status ----------
CREATE OR REPLACE FUNCTION public.rpc_split_order_item_status(p_item_id uuid, p_n_picked integer, p_n_waiting integer, p_n_missing integer, p_checked_by uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_row public.order_items%rowtype;
  v_order_id uuid;
  v_all_picked boolean;
  v_new_picked_id uuid;
  v_new_waiting_id uuid;
  v_new_missing_id uuid;
  v_has_sources boolean := false;
  v_source_total int := 0;
  v_total_remaining int := 0;
  v_last_seq int := 0;
  v_missing_alloc int := 0;
  v_target record;
  v_alloc_total int := 0;
begin
  if not exists (select 1 from public.admins where user_id = auth.uid()) then
    raise exception 'Solo administradores pueden usar esta función';
  end if;

  select * into v_row from public.order_items where id = p_item_id;
  if not found then
    raise exception 'Ítem no encontrado';
  end if;

  if p_n_picked < 0 or p_n_waiting < 0 or p_n_missing < 0 then
    raise exception 'Las cantidades no pueden ser negativas';
  end if;

  if (coalesce(p_n_picked, 0) + coalesce(p_n_waiting, 0) + coalesce(p_n_missing, 0)) <> v_row.quantity then
    raise exception 'La suma de cantidades (apartado + espera + sin stock) debe ser igual a la cantidad del ítem (%); recibido: picked=%, waiting=%, missing=%',
      v_row.quantity, p_n_picked, p_n_waiting, p_n_missing;
  end if;

  v_order_id := v_row.order_id;

  -- Insertar filas por estado (solo si la cantidad es > 0)
  if coalesce(p_n_picked, 0) > 0 then
    insert into public.order_items (
      order_id, variant_id, product_name, color, size, quantity, price_snapshot, imagen,
      status, checked_by, checked_at
    ) values (
      v_order_id, v_row.variant_id, v_row.product_name, v_row.color, v_row.size,
      p_n_picked, v_row.price_snapshot, v_row.imagen,
      'picked', p_checked_by, now()
    )
    returning id into v_new_picked_id;
  end if;

  if coalesce(p_n_waiting, 0) > 0 then
    insert into public.order_items (
      order_id, variant_id, product_name, color, size, quantity, price_snapshot, imagen,
      status, checked_by, checked_at
    ) values (
      v_order_id, v_row.variant_id, v_row.product_name, v_row.color, v_row.size,
      p_n_waiting, v_row.price_snapshot, v_row.imagen,
      'waiting', p_checked_by, now()
    )
    returning id into v_new_waiting_id;
  end if;

  if coalesce(p_n_missing, 0) > 0 then
    insert into public.order_items (
      order_id, variant_id, product_name, color, size, quantity, price_snapshot, imagen,
      status, checked_by, checked_at
    ) values (
      v_order_id, v_row.variant_id, v_row.product_name, v_row.color, v_row.size,
      p_n_missing, v_row.price_snapshot, v_row.imagen,
      'missing', p_checked_by, now()
    )
    returning id into v_new_missing_id;
  end if;

  -- Redistribuir trazas de stock de forma proporcional y determinista.
  -- Nunca inferir depósito por status dentro del split.
  select exists (
    select 1
    from public.order_item_stock_sources s
    where s.order_item_id = p_item_id
      and greatest(coalesce(s.qty, 0), 0) > 0
  ) into v_has_sources;

  if v_has_sources then
    create temporary table if not exists tmp_split_sources (
      warehouse_id uuid primary key,
      remaining_qty int not null
    ) on commit drop;

    create temporary table if not exists tmp_split_targets (
      seq int primary key,
      item_id uuid not null,
      qty int not null
    ) on commit drop;

    create temporary table if not exists tmp_split_alloc (
      warehouse_id uuid primary key,
      alloc_qty int not null default 0,
      remainder numeric not null default 0
    ) on commit drop;

    truncate table tmp_split_sources;
    truncate table tmp_split_targets;
    truncate table tmp_split_alloc;

    insert into tmp_split_sources (warehouse_id, remaining_qty)
    select
      s.warehouse_id,
      sum(greatest(coalesce(s.qty, 0), 0))::int as remaining_qty
    from public.order_item_stock_sources s
    where s.order_item_id = p_item_id
    group by s.warehouse_id;

    select coalesce(sum(remaining_qty), 0)::int
    into v_source_total
    from tmp_split_sources;

    if v_source_total <> v_row.quantity then
      raise exception
        'Inconsistencia en fuentes de stock del ítem %: quantity=%, sum(sources)=%',
        p_item_id, v_row.quantity, v_source_total;
    end if;

    if v_new_picked_id is not null then
      insert into tmp_split_targets (seq, item_id, qty)
      values (1, v_new_picked_id, p_n_picked);
    end if;
    if v_new_waiting_id is not null then
      insert into tmp_split_targets (seq, item_id, qty)
      values (2, v_new_waiting_id, p_n_waiting);
    end if;
    if v_new_missing_id is not null then
      insert into tmp_split_targets (seq, item_id, qty)
      values (3, v_new_missing_id, p_n_missing);
    end if;

    select coalesce(max(seq), 0) into v_last_seq from tmp_split_targets;
    v_total_remaining := v_row.quantity;

    for v_target in
      select seq, item_id, qty
      from tmp_split_targets
      order by seq
    loop
      if coalesce(v_target.qty, 0) <= 0 then
        continue;
      end if;

      if v_target.seq = v_last_seq then
        insert into public.order_item_stock_sources (order_item_id, warehouse_id, qty)
        select v_target.item_id, s.warehouse_id, s.remaining_qty
        from tmp_split_sources s
        where s.remaining_qty > 0;

        update tmp_split_sources
        set remaining_qty = 0
        where remaining_qty > 0;

        v_total_remaining := 0;
        continue;
      end if;

      if v_total_remaining <= 0 then
        raise exception 'No hay cantidad remanente para redistribuir fuentes en split de %', p_item_id;
      end if;

      truncate table tmp_split_alloc;

      insert into tmp_split_alloc (warehouse_id, alloc_qty, remainder)
      select
        s.warehouse_id,
        floor((s.remaining_qty::numeric * v_target.qty::numeric) / v_total_remaining::numeric)::int as alloc_qty,
        ((s.remaining_qty::numeric * v_target.qty::numeric) / v_total_remaining::numeric)
          - floor((s.remaining_qty::numeric * v_target.qty::numeric) / v_total_remaining::numeric) as remainder
      from tmp_split_sources s
      where s.remaining_qty > 0;

      select v_target.qty - coalesce(sum(a.alloc_qty), 0)::int
      into v_missing_alloc
      from tmp_split_alloc a;

      if v_missing_alloc > 0 then
        update tmp_split_alloc a
        set alloc_qty = alloc_qty + 1
        from (
          select a2.warehouse_id
          from tmp_split_alloc a2
          join tmp_split_sources s2 on s2.warehouse_id = a2.warehouse_id
          where (s2.remaining_qty - a2.alloc_qty) > 0
          order by a2.remainder desc, a2.warehouse_id
          limit v_missing_alloc
        ) inc
        where a.warehouse_id = inc.warehouse_id;
      end if;

      select coalesce(sum(a.alloc_qty), 0)::int
      into v_alloc_total
      from tmp_split_alloc a;

      if v_alloc_total <> v_target.qty then
        raise exception
          'No se pudo asignar exactamente fuentes para split de % (target=%, alloc=%)',
          p_item_id, v_target.qty, v_alloc_total;
      end if;

      insert into public.order_item_stock_sources (order_item_id, warehouse_id, qty)
      select v_target.item_id, a.warehouse_id, a.alloc_qty
      from tmp_split_alloc a
      where a.alloc_qty > 0;

      update tmp_split_sources s
      set remaining_qty = s.remaining_qty - a.alloc_qty
      from tmp_split_alloc a
      where s.warehouse_id = a.warehouse_id;

      if exists (
        select 1
        from tmp_split_sources s
        where s.remaining_qty < 0
      ) then
        raise exception 'Redistribución inválida: fuentes negativas en split de %', p_item_id;
      end if;

      v_total_remaining := v_total_remaining - v_target.qty;
    end loop;
  end if;

  -- Eliminar el ítem original al final (cascada elimina sus sources previas).
  delete from public.order_items where id = p_item_id;

  select public.has_all_items_picked(v_order_id) into v_all_picked;

  return json_build_object(
    'order_id', v_order_id,
    'all_items_picked', v_all_picked,
    'split_item_ids', json_build_object(
      'picked', v_new_picked_id,
      'waiting', v_new_waiting_id,
      'missing', v_new_missing_id
    ),
    'had_sources', v_has_sources
  );
end;
$function$
;

-- ---------- rpc_admin_set_order_extras ----------
CREATE OR REPLACE FUNCTION public.rpc_admin_set_order_extras(p_order_id uuid, p_extras jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_status text;
  v_notes_text text;
  v_notes jsonb;
  v_subtotal numeric;
  v_shipping numeric;
  v_discount numeric;
  v_extras_amount numeric;
  v_extras_percentage numeric;
  v_total numeric;
  v_order_number text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.admins
    WHERE user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Solo administradores pueden cargar extras';
  END IF;

  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'rpc_admin_set_order_extras: order_id inválido'
      USING ERRCODE = '22023';
  END IF;

  IF p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' THEN
    RAISE EXCEPTION 'rpc_admin_set_order_extras: extras inválidos'
      USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_shipping := coalesce(nullif(p_extras->>'shipping', '')::numeric, 0);
    v_discount := coalesce(nullif(p_extras->>'discount', '')::numeric, 0);
    v_extras_amount := coalesce(nullif(p_extras->>'extras_amount', '')::numeric, 0);
    v_extras_percentage := coalesce(nullif(p_extras->>'extras_percentage', '')::numeric, 0);
  EXCEPTION
    WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'rpc_admin_set_order_extras: valores extra inválidos'
        USING ERRCODE = '22023';
  END;

  IF v_shipping < 0 OR v_discount < 0 OR v_extras_amount < 0 OR v_extras_percentage < 0 THEN
    RAISE EXCEPTION 'rpc_admin_set_order_extras: los extras no pueden ser negativos'
      USING ERRCODE = '22023';
  END IF;

  IF v_extras_percentage > 100 THEN
    RAISE EXCEPTION 'rpc_admin_set_order_extras: el porcentaje no puede pasar de 100'
      USING ERRCODE = '22023';
  END IF;

  IF v_shipping = 0 AND v_discount = 0 AND v_extras_amount = 0 AND v_extras_percentage = 0 THEN
    RAISE EXCEPTION 'rpc_admin_set_order_extras: cargá un envío, un descuento o un extra'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.status, o.order_number, o.notes
  INTO v_status, v_order_number, v_notes_text
  FROM public.orders o
  WHERE o.id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'rpc_admin_set_order_extras: pedido inexistente'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_status NOT IN ('active', 'closing_soon', 'closed', 'sent') THEN
    RAISE EXCEPTION
      'rpc_admin_set_order_extras: no se puede editar un pedido en estado %',
      v_status
      USING ERRCODE = 'P0001';
  END IF;

  BEGIN
    v_notes := coalesce(nullif(v_notes_text, '')::jsonb, '{}'::jsonb);
    IF jsonb_typeof(v_notes) <> 'object' THEN
      v_notes := '{}'::jsonb;
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      v_notes := '{}'::jsonb;
  END;

  v_notes := v_notes || jsonb_build_object(
    'shipping', v_shipping,
    'discount', v_discount,
    'extras_amount', v_extras_amount,
    'extras_percentage', v_extras_percentage
  );

  SELECT coalesce(sum(oi.price_snapshot * oi.quantity), 0)
  INTO v_subtotal
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'expired');

  v_total :=
    v_subtotal
    + v_shipping
    - v_discount
    + v_extras_amount
    + CASE
        WHEN v_extras_percentage > 0 THEN v_subtotal * v_extras_percentage / 100
        ELSE 0
      END;

  UPDATE public.orders
  SET notes = v_notes::text,
      total_amount = v_total,
      updated_at = now()
  WHERE id = p_order_id;

  RETURN json_build_object(
    'ok', true,
    'order_id', p_order_id,
    'order_number', v_order_number,
    'total_amount', v_total
  );
END;
$function$
;

-- ---------- fn_cancel_missing_items_on_close ----------
CREATE OR REPLACE FUNCTION public.fn_cancel_missing_items_on_close(p_order_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_rec       record;
  v_cancelled integer := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.order_items oi
     WHERE oi.order_id = p_order_id
       AND lower(trim(coalesce(oi.status, ''))) = 'missing'
  ) THEN
    RETURN 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.order_items oi
     WHERE oi.order_id = p_order_id
       AND lower(trim(coalesce(oi.status, ''))) NOT IN ('missing', 'cancelled', 'expired')
  ) THEN
    RETURN 0;
  END IF;

  PERFORM public.fn_orders_exclude_missing_from_total(p_order_id);

  FOR v_rec IN
    SELECT oi.variant_id, sum(greatest(coalesce(s.qty, 0), 0))::integer AS units
      FROM public.order_items oi
      JOIN public.order_item_stock_sources s ON s.order_item_id = oi.id
     WHERE oi.order_id = p_order_id
       AND lower(trim(coalesce(oi.status, ''))) = 'missing'
       AND oi.variant_id IS NOT NULL
     GROUP BY oi.variant_id
     ORDER BY oi.variant_id
  LOOP
    IF v_rec.units > 0 THEN
      UPDATE public.product_variants pv
         SET reserved_qty = greatest(coalesce(pv.reserved_qty, 0) - v_rec.units, 0)
       WHERE pv.id = v_rec.variant_id;
    END IF;
  END LOOP;

  UPDATE public.order_items oi
     SET status = 'cancelled',
         updated_at = now()
   WHERE oi.order_id = p_order_id
     AND lower(trim(coalesce(oi.status, ''))) = 'missing';

  GET DIAGNOSTICS v_cancelled = ROW_COUNT;
  RETURN v_cancelled;
END
$function$
;

-- ---------- trgfn_orders_cancel_missing_items_on_close ----------
CREATE OR REPLACE FUNCTION public.trgfn_orders_cancel_missing_items_on_close()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  PERFORM public.fn_cancel_missing_items_on_close(NEW.id);
  RETURN NULL;
END
$function$
;

CREATE TRIGGER trg_orders_total_exclude_missing BEFORE UPDATE OF total_amount ON public.orders
  FOR EACH ROW EXECUTE FUNCTION trg_orders_total_exclude_missing();
CREATE TRIGGER trg_order_item_missing_adjust_total AFTER INSERT OR UPDATE OF status ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION trg_order_item_missing_adjust_total();
CREATE TRIGGER trg_orders_cancel_missing_items_on_close AFTER UPDATE OF status ON public.orders
  FOR EACH ROW WHEN (new.status = 'closed' AND old.status IS DISTINCT FROM 'closed')
  EXECUTE FUNCTION trgfn_orders_cancel_missing_items_on_close();
