-- 438 — Cierre durante la gracia, retiro común con cierre pedido, feriado 1/1/2027 y motivos de baja.
--
-- 1) rpc_close_order y rpc_customer_request_close rechazaban ("Pedido vencido") desde dismantle_at, aunque el
--    pedido sigue vivo después y la web le dice a la clienta que todavía puede cerrarlo.
--    La gracia pasa de 24 h a "el mediodía del día hábil siguiente al último aviso": el aviso sale a las 10 de la
--    mañana posterior al plazo, y con 24 h quien contestaba después de las 17 ya no llegaba.
-- 2) rpc_orders_daily_maintenance vencía pedidos de retiro común en los que la clienta ya había pedido cerrar.
-- 3) El límite queda en un solo lugar: fn_order_close_limit_at.
-- 4) rpc_admin_dismantle_order desarma con motivo. El pedido se borra; el motivo queda en order_dismantle_reasons.
--    rpc_cancel_order_full no cambia (la sigue usando el panel anterior, sin motivo).
--
-- Las funciones existentes se modifican reemplazando una sola condición sobre la definición VIVA: si la condición
-- no aparece exactamente una vez, la migración aborta entera en vez de pisar un cambio ajeno.

BEGIN;

-- Primer día después del plazo en que el equipo atiende (lunes a sábado, no feriado): ahí sale el último aviso.
CREATE OR REPLACE FUNCTION public.fn_order_grace_notice_day(p_deadline_day date)
RETURNS date
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT min(d)::date
  FROM generate_series(p_deadline_day + 1, p_deadline_day + 30, interval '1 day') d
  WHERE extract(isodow FROM d) < 7
    AND NOT EXISTS (SELECT 1 FROM public.order_deadline_holidays h WHERE h.holiday_date = d::date);
$$;
REVOKE ALL ON FUNCTION public.fn_order_grace_notice_day(date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_order_close_limit_at(p_order_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT CASE
    WHEN o.dismantle_at IS NULL THEN 'infinity'::timestamptz
    WHEN coalesce(o.local_deferred_pickup, false) THEN o.dismantle_at
    -- Retiro común con el cierre ya pedido: espera que la clienta pase; lo resuelve el equipo.
    WHEN lower(trim(coalesce(t.name, ''))) IN ('retira local', 'retiro de local')
      AND coalesce(o.notes, '') ~ '"customer_requested_close"\s*:\s*true' THEN 'infinity'::timestamptz
    ELSE (public.fn_next_business_day(public.fn_order_grace_notice_day(
            (o.dismantle_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) + 1) + time '12:00')
         AT TIME ZONE 'America/Argentina/Buenos_Aires'
  END
  FROM public.orders o
  LEFT JOIN public.transports t ON t.id = o.transport_id
  WHERE o.id = p_order_id;
$$;
REVOKE ALL ON FUNCTION public.fn_order_close_limit_at(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION pg_temp.reemplazar(p_fn regprocedure, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(p_fn);
  v_n int := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
BEGIN
  IF v_n <> 1 THEN
    RAISE EXCEPTION '438: en % la condición esperada aparece % veces (debe ser 1). No se aplicó nada.', p_fn, v_n;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END $$;

SELECT pg_temp.reemplazar('public.rpc_close_order(uuid,text)',
  'IF v_dismantle_at IS NOT NULL AND now() >= v_dismantle_at THEN',
  'IF now() >= public.fn_order_close_limit_at(p_order_id) THEN');

SELECT pg_temp.reemplazar('public.rpc_customer_request_close(uuid)',
  'IF v_order.dismantle_at IS NOT NULL AND now() >= v_order.dismantle_at THEN',
  'IF now() >= public.fn_order_close_limit_at(p_order_id) THEN');

SELECT pg_temp.reemplazar('public.rpc_orders_daily_maintenance()',
  $q$(coalesce(o.local_deferred_pickup, false) = false AND now() >= o.dismantle_at + interval '24 hours')$q$,
  $q$(coalesce(o.local_deferred_pickup, false) = false AND now() >= public.fn_order_close_limit_at(o.id))$q$);

-- Año Nuevo: el alta en la pantalla de Feriados solo afecta pedidos nuevos; acá también se corren los abiertos.
INSERT INTO public.order_deadline_holidays (holiday_date, reason)
VALUES ('2027-01-01', 'Año Nuevo') ON CONFLICT (holiday_date) DO NOTHING;

UPDATE public.orders
SET dismantle_at = (public.fn_next_business_day('2027-01-01') + time '17:00')
                   AT TIME ZONE 'America/Argentina/Buenos_Aires',
    updated_at = now()
WHERE status IN ('active', 'closing_soon')
  AND coalesce(local_deferred_pickup, false) = false
  AND (dismantle_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date = '2027-01-01';

-- IF NOT EXISTS: el rollback conserva la tabla y 438 se puede volver a aplicar.
CREATE TABLE IF NOT EXISTS public.order_dismantle_reasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Sin FK a orders: el pedido se borra al desarmarlo.
  order_id uuid NOT NULL,
  order_number text,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  order_source text,
  order_status text,
  units integer NOT NULL DEFAULT 0,
  total_amount numeric,
  order_created_at timestamptz,
  dismantle_at timestamptz,
  reason text NOT NULL CHECK (reason IN ('no_respondio', 'ya_no_lo_quiere', 'pago_o_envio', 'falto_producto',
                                         'rearmado', 'prueba_o_duplicado', 'otro')),
  detail text CHECK (length(detail) <= 300),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_dismantle_reasons_created ON public.order_dismantle_reasons (created_at);
ALTER TABLE public.order_dismantle_reasons ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_dismantle_reasons FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.order_dismantle_reasons TO authenticated;
DROP POLICY IF EXISTS order_dismantle_reasons_admin_read ON public.order_dismantle_reasons;
CREATE POLICY order_dismantle_reasons_admin_read ON public.order_dismantle_reasons FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()));

CREATE FUNCTION public.rpc_admin_dismantle_order(p_order_id uuid, p_reason text, p_detail text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_order public.orders%rowtype;
  v_units int;
  v_result json;
  v_detail text := nullif(trim(coalesce(p_detail, '')), '');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Solo administradores pueden desarmar pedidos';
  END IF;
  IF p_reason IS NULL THEN
    RAISE EXCEPTION 'Elegí un motivo';
  END IF;
  IF p_reason = 'otro' AND v_detail IS NULL THEN
    RAISE EXCEPTION 'Contá qué pasó';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  SELECT coalesce(sum(oi.quantity), 0) INTO v_units
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND lower(trim(coalesce(oi.status, ''))) NOT IN ('cancelled', 'missing')
    AND coalesce(oi.price_snapshot, 0) >= 0;

  v_result := public.rpc_cancel_order_full(p_order_id);

  -- Si otra persona ya lo había desarmado no hay pedido que registrar.
  IF v_order.id IS NOT NULL THEN
    INSERT INTO public.order_dismantle_reasons (order_id, order_number, customer_id, order_source, order_status,
      units, total_amount, order_created_at, dismantle_at, reason, detail, created_by)
    VALUES (v_order.id, v_order.order_number, v_order.customer_id, v_order.source, v_order.status,
      v_units, v_order.total_amount, v_order.created_at, v_order.dismantle_at, p_reason, v_detail, auth.uid());
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.rpc_admin_dismantle_order(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_admin_dismantle_order(uuid, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
