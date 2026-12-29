-- 409_false_stock_reports.sql
-- Aviso de falso stock (NEGOCIO CONFIRMADO 2026-11-11).
--
-- Cuando una operación deja un talle en stock vendible 0, el admin responde
-- "es la última", "hay más" (suma relativa al depósito de la superficie) o
-- "dar aviso" (solo aviso, no corrige stock).
--
-- Aplicado en producción el 2026-11-11 (migración 20261111133459), con aprobación explícita.
-- Rollback: 409_ROLLBACK_false_stock_reports.sql

BEGIN;

CREATE TABLE public.stock_false_stock_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id uuid NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE,
  size text NOT NULL,
  answer text NOT NULL,
  qty_added integer,
  origin text NOT NULL,
  origin_ref text,
  warehouse_id uuid REFERENCES public.warehouses(id) ON DELETE SET NULL,
  reported_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  alert_status text,
  report_count integer NOT NULL DEFAULT 1,
  last_reported_at timestamptz,
  resolved_by uuid,
  resolved_at timestamptz,
  operation_id text,
  CONSTRAINT stock_false_stock_reports_answer_chk
    CHECK (answer IN ('last', 'more', 'alert')),
  CONSTRAINT stock_false_stock_reports_origin_chk
    CHECK (origin IN ('orders', 'retiro', 'pau', 'public_sales')),
  CONSTRAINT stock_false_stock_reports_qty_chk
    CHECK (
      (answer = 'more' AND qty_added IS NOT NULL AND qty_added BETWEEN 1 AND 9999)
      OR (answer <> 'more' AND qty_added IS NULL)
    ),
  CONSTRAINT stock_false_stock_reports_alert_chk
    CHECK (
      (answer = 'alert' AND alert_status IN ('open', 'done'))
      OR (answer <> 'alert' AND alert_status IS NULL)
    )
);

COMMENT ON TABLE public.stock_false_stock_reports IS
  'canonical:409 — respuestas del aviso de falso stock. answer=alert es solo aviso; el stock se corrige desde /stock.';

CREATE UNIQUE INDEX stock_false_stock_reports_one_open_alert
  ON public.stock_false_stock_reports (variant_id, size)
  WHERE answer = 'alert' AND alert_status = 'open';

CREATE INDEX stock_false_stock_reports_episode
  ON public.stock_false_stock_reports (variant_id, size, created_at DESC);

CREATE INDEX stock_false_stock_reports_alert_list
  ON public.stock_false_stock_reports (alert_status, last_reported_at DESC);

CREATE UNIQUE INDEX stock_false_stock_reports_operation
  ON public.stock_false_stock_reports (operation_id)
  WHERE operation_id IS NOT NULL;

ALTER TABLE public.stock_false_stock_reports ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.stock_false_stock_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stock_false_stock_reports TO service_role;

-- ---------------------------------------------------------------------------
-- ¿Hay que preguntar? Vendible 0, sin aviso abierto y sin respuesta en este
-- episodio (desde la última vez que el talle tuvo stock positivo en
-- general o venta-publico).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_false_stock_should_ask(p_variant_id uuid, p_size text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_size text := public.fn_norm_size(p_size);
  v_last_positive timestamptz;
BEGIN
  IF p_variant_id IS NULL OR v_size IS NULL OR v_size = '' THEN
    RETURN false;
  END IF;
  IF public.fn_sellable_qty(p_variant_id, v_size) <> 0 THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.stock_false_stock_reports r
    WHERE r.variant_id = p_variant_id
      AND r.size = v_size
      AND r.answer = 'alert'
      AND r.alert_status = 'open'
  ) THEN
    RETURN false;
  END IF;

  SELECT max(l.created_at)
    INTO v_last_positive
  FROM public.stock_ledger l
  JOIN public.warehouses w ON w.id = l.warehouse_id
  WHERE l.variant_id = p_variant_id
    AND public.fn_norm_size(l.size) = v_size
    AND l.qty_after > 0
    AND w.code IN ('general', 'venta-publico');

  IF EXISTS (
    SELECT 1
    FROM public.stock_false_stock_reports r
    WHERE r.variant_id = p_variant_id
      AND r.size = v_size
      AND r.created_at > coalesce(v_last_positive, '-infinity'::timestamptz)
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_false_stock_should_ask(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_false_stock_check(p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_item jsonb;
  v_variant uuid;
  v_size text;
  v_seen text[] := ARRAY[]::text[];
  v_key text;
  v_out jsonb := '[]'::jsonb;
  v_name text;
  v_color text;
BEGIN
  PERFORM public.fyl_require_admin_or_internal();
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RETURN jsonb_build_object('items', '[]'::jsonb);
  END IF;
  IF jsonb_array_length(p_items) > 80 THEN
    RAISE EXCEPTION 'Demasiados talles para revisar';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    BEGIN
      v_variant := nullif(v_item->>'variant_id', '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      CONTINUE;
    END;
    v_size := public.fn_norm_size(v_item->>'size');
    IF v_variant IS NULL OR v_size IS NULL OR v_size = '' THEN
      CONTINUE;
    END IF;
    v_key := v_variant::text || '|' || v_size;
    IF v_key = ANY (v_seen) THEN
      CONTINUE;
    END IF;
    v_seen := array_append(v_seen, v_key);
    IF NOT public.fn_false_stock_should_ask(v_variant, v_size) THEN
      CONTINUE;
    END IF;

    SELECT p.name, pv.color
      INTO v_name, v_color
    FROM public.product_variants pv
    JOIN public.products p ON p.id = pv.product_id
    WHERE pv.id = v_variant;

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'variant_id', v_variant,
      'size', v_size,
      'product_name', coalesce(v_name, 'Producto'),
      'color', coalesce(v_color, '')
    ));
  END LOOP;

  RETURN jsonb_build_object('items', v_out);
END;
$$;

CREATE FUNCTION public.rpc_false_stock_answer(
  p_variant_id uuid,
  p_size text,
  p_answer text,
  p_qty integer,
  p_origin text,
  p_origin_ref text,
  p_operation_id text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_size text := public.fn_norm_size(p_size);
  v_uid uuid := auth.uid();
  v_wh uuid;
  v_code text;
  v_row_id uuid;
  v_before integer;
  v_after integer;
  v_product uuid;
  v_existing_id uuid;
  v_existing_answer text;
  v_alert_id uuid;
  v_report_id uuid;
BEGIN
  PERFORM public.fyl_require_admin_or_internal();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión de admin requerida' USING ERRCODE = '42501';
  END IF;
  IF p_variant_id IS NULL OR v_size IS NULL OR v_size = '' THEN
    RAISE EXCEPTION 'Talle inválido';
  END IF;
  IF p_answer NOT IN ('last', 'more', 'alert') THEN
    RAISE EXCEPTION 'Respuesta inválida';
  END IF;
  IF p_origin NOT IN ('orders', 'retiro', 'pau', 'public_sales') THEN
    RAISE EXCEPTION 'Origen inválido';
  END IF;
  IF p_answer = 'more' AND (p_qty IS NULL OR p_qty < 1 OR p_qty > 9999) THEN
    RAISE EXCEPTION 'La cantidad tiene que ser un entero entre 1 y 9999';
  END IF;

  IF p_operation_id IS NOT NULL AND btrim(p_operation_id) <> '' THEN
    SELECT r.id, r.answer
      INTO v_existing_id, v_existing_answer
    FROM public.stock_false_stock_reports r
    WHERE r.operation_id = p_operation_id;
    IF v_existing_id IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'duplicate', 'id', v_existing_id, 'answer', v_existing_answer);
    END IF;
  ELSE
    p_operation_id := NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('false_stock'), hashtext(p_variant_id::text || '|' || v_size));

  IF p_operation_id IS NOT NULL THEN
    SELECT r.id, r.answer
      INTO v_existing_id, v_existing_answer
    FROM public.stock_false_stock_reports r
    WHERE r.operation_id = p_operation_id;
    IF v_existing_id IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'duplicate', 'id', v_existing_id, 'answer', v_existing_answer);
    END IF;
  END IF;

  IF NOT public.fn_false_stock_should_ask(p_variant_id, v_size) THEN
    -- El aviso ya está abierto: un "dar aviso" en vuelo solo suma el contador.
    IF p_answer = 'alert' THEN
      UPDATE public.stock_false_stock_reports
      SET report_count = report_count + 1,
          last_reported_at = now(),
          origin = p_origin,
          origin_ref = nullif(btrim(coalesce(p_origin_ref, '')), ''),
          operation_id = coalesce(p_operation_id, operation_id)
      WHERE variant_id = p_variant_id
        AND size = v_size
        AND answer = 'alert'
        AND alert_status = 'open'
        AND (p_operation_id IS NULL OR operation_id IS DISTINCT FROM p_operation_id)
      RETURNING id INTO v_alert_id;
      IF v_alert_id IS NOT NULL THEN
        RETURN jsonb_build_object('status', 'ok', 'id', v_alert_id, 'answer', 'alert');
      END IF;
    END IF;
    RETURN jsonb_build_object('status', 'noop');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.product_variants WHERE id = p_variant_id) THEN
    RAISE EXCEPTION 'El producto ya no existe';
  END IF;

  IF p_answer = 'more' THEN
    v_code := CASE WHEN p_origin = 'public_sales' THEN 'venta-publico' ELSE 'general' END;
    SELECT w.id INTO v_wh FROM public.warehouses w WHERE w.code = v_code LIMIT 1;
    IF v_wh IS NULL THEN
      RAISE EXCEPTION 'Depósito % no encontrado', v_code;
    END IF;

    SELECT vss.id, coalesce(vss.stock_qty, 0)
      INTO v_row_id, v_before
    FROM public.variant_size_warehouse_stock vss
    WHERE vss.variant_id = p_variant_id
      AND vss.warehouse_id = v_wh
      AND public.fn_norm_size(vss.size) = v_size
    ORDER BY (vss.size = v_size) DESC
    LIMIT 1
    FOR UPDATE;

    IF v_row_id IS NULL THEN
      v_before := 0;
      v_after := p_qty;
      INSERT INTO public.variant_size_warehouse_stock (variant_id, size, warehouse_id, stock_qty)
      VALUES (p_variant_id, v_size, v_wh, p_qty);
    ELSE
      UPDATE public.variant_size_warehouse_stock
      SET stock_qty = coalesce(stock_qty, 0) + p_qty,
          updated_at = now()
      WHERE id = v_row_id
      RETURNING stock_qty INTO v_after;
    END IF;

    SELECT pv.product_id INTO v_product
    FROM public.product_variants pv
    WHERE pv.id = p_variant_id;

    PERFORM public.log_stock_change(
      v_product,
      p_variant_id,
      v_size,
      v_wh,
      'adjustment',
      v_before,
      v_after,
      NULL,
      NULL,
      'falso stock: hay más (origen ' || p_origin || ')'
    );
  END IF;

  IF p_answer = 'alert' THEN
    UPDATE public.stock_false_stock_reports
    SET report_count = report_count + 1,
        last_reported_at = now(),
        origin = p_origin,
        origin_ref = p_origin_ref,
        operation_id = p_operation_id
    WHERE variant_id = p_variant_id
      AND size = v_size
      AND answer = 'alert'
      AND alert_status = 'open'
    RETURNING id INTO v_alert_id;

    IF v_alert_id IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'ok', 'id', v_alert_id, 'answer', 'alert');
    END IF;
  END IF;

  INSERT INTO public.stock_false_stock_reports (
    variant_id, size, answer, qty_added, origin, origin_ref, warehouse_id,
    reported_by, alert_status, report_count, last_reported_at, operation_id
  ) VALUES (
    p_variant_id,
    v_size,
    p_answer,
    CASE WHEN p_answer = 'more' THEN p_qty ELSE NULL END,
    p_origin,
    nullif(btrim(coalesce(p_origin_ref, '')), ''),
    CASE WHEN p_answer = 'more' THEN v_wh ELSE NULL END,
    v_uid,
    CASE WHEN p_answer = 'alert' THEN 'open' ELSE NULL END,
    1,
    CASE WHEN p_answer = 'alert' THEN now() ELSE NULL END,
    p_operation_id
  )
  RETURNING id INTO v_report_id;

  RETURN jsonb_build_object('status', 'ok', 'id', v_report_id, 'answer', p_answer);
END;
$$;

CREATE FUNCTION public.rpc_false_stock_list_alerts(p_status text DEFAULT 'open')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_status text := coalesce(p_status, 'open');
  v_rows jsonb;
BEGIN
  PERFORM public.fyl_require_admin_or_internal();
  IF v_status NOT IN ('open', 'done') THEN
    RAISE EXCEPTION 'Estado inválido';
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.sort_at DESC), '[]'::jsonb)
    INTO v_rows
  FROM (
    SELECT
      r.id,
      coalesce(p.name, 'Producto') AS product_name,
      coalesce(pv.color, '') AS color,
      r.size,
      r.origin,
      r.origin_ref,
      r.report_count,
      r.created_at,
      r.last_reported_at,
      coalesce(r.last_reported_at, r.created_at) AS sort_at,
      a.email AS reported_by_email,
      r.resolved_at
    FROM public.stock_false_stock_reports r
    JOIN public.product_variants pv ON pv.id = r.variant_id
    JOIN public.products p ON p.id = pv.product_id
    LEFT JOIN public.admins a ON a.user_id = r.reported_by
    WHERE r.answer = 'alert'
      AND r.alert_status = v_status
    ORDER BY coalesce(r.last_reported_at, r.created_at) DESC
    LIMIT 200
  ) x;

  RETURN jsonb_build_object('alerts', v_rows);
END;
$$;

CREATE FUNCTION public.rpc_false_stock_resolve_alert(p_alert_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_status text;
BEGIN
  PERFORM public.fyl_require_admin_or_internal();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión de admin requerida' USING ERRCODE = '42501';
  END IF;
  IF p_alert_id IS NULL THEN
    RAISE EXCEPTION 'Aviso inválido';
  END IF;

  SELECT r.alert_status
    INTO v_status
  FROM public.stock_false_stock_reports r
  WHERE r.id = p_alert_id
    AND r.answer = 'alert'
  FOR UPDATE;

  IF v_status IS NULL THEN
    RETURN jsonb_build_object('status', 'missing');
  END IF;
  IF v_status = 'done' THEN
    RETURN jsonb_build_object('status', 'done');
  END IF;

  UPDATE public.stock_false_stock_reports
  SET alert_status = 'done',
      resolved_by = v_uid,
      resolved_at = now()
  WHERE id = p_alert_id;

  RETURN jsonb_build_object('status', 'done');
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_false_stock_check(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rpc_false_stock_answer(uuid, text, text, integer, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rpc_false_stock_list_alerts(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rpc_false_stock_resolve_alert(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.rpc_false_stock_check(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_false_stock_answer(uuid, text, text, integer, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_false_stock_list_alerts(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_false_stock_resolve_alert(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.rpc_false_stock_check(jsonb) IS
  'canonical:409 — talles en stock 0 que todavía no se respondieron en este episodio.';
COMMENT ON FUNCTION public.rpc_false_stock_answer(uuid, text, text, integer, text, text, text) IS
  'canonical:409 — last no toca stock; more suma al depósito de la superficie; alert solo avisa.';
COMMENT ON FUNCTION public.rpc_false_stock_list_alerts(text) IS
  'canonical:409 — listado del módulo Falso stock. No corrige stock.';
COMMENT ON FUNCTION public.rpc_false_stock_resolve_alert(uuid) IS
  'canonical:409 — marca un aviso como Listo. No toca stock.';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
