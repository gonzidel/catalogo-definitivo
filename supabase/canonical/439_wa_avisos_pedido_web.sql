-- 439 — Dos avisos de WhatsApp para pedidos web con envío que están por caerse. SE INSTALA APAGADO.
--
--   pedido_por_vencer  último día hábil antes del plazo, desde las 10:00
--   pedido_en_gracia   mañana siguiente al plazo (lunes a sábado, no feriados), desde las 9:00
--
-- Interruptor propio: wa_pedidos_web_settings.modo = off | prueba | live. No usa wa_settings.enabled_kinds ni las
-- plantillas pedido_plazo_* (hablan de mínimo 4 y enlazan al sitio de pruebas), pero si wa_settings.mode = 'off'
-- tampoco sale nada.
-- Requiere 438 (cerrar durante la gracia), las cuatro plantillas aprobadas y wa-dispatch con
-- fn_wa_pedidos_web_revisar ANTES de pasar a 'live'.

BEGIN;

CREATE TABLE public.wa_pedidos_web_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  modo text NOT NULL DEFAULT 'off' CHECK (modo IN ('off', 'prueba', 'live')),
  telefonos_prueba text[] NOT NULL DEFAULT '{}',
  tope_diario integer NOT NULL DEFAULT 30 CHECK (tope_diario >= 0),
  -- Las clientas nuevas todavía no tienen línea asignada.
  linea_sin_asignar text NOT NULL DEFAULT 'fati' CHECK (linea_sin_asignar IN ('ani', 'fati')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.wa_pedidos_web_settings DEFAULT VALUES;
ALTER TABLE public.wa_pedidos_web_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wa_pedidos_web_settings FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_old FROM pg_constraint
  WHERE conrelid = 'public.wa_outbox'::regclass AND conname = 'wa_outbox_kind_check';
  v_new := replace(v_old, 'ARRAY[''order_deadline_reached''::text,',
    'ARRAY[''pedido_por_vencer''::text, ''pedido_en_gracia''::text, ''order_deadline_reached''::text,');
  IF v_new IS NULL OR v_new = v_old THEN
    RAISE EXCEPTION '439: wa_outbox_kind_check no tiene la forma esperada. No se aplicó nada.';
  END IF;
  ALTER TABLE public.wa_outbox DROP CONSTRAINT wa_outbox_kind_check;
  EXECUTE 'ALTER TABLE public.wa_outbox ADD CONSTRAINT wa_outbox_kind_check ' || v_new;
END $$;

CREATE FUNCTION public.fn_wa_pedidos_web_texto(p_kind text, p_linea text, p_nombre text, p_plazo text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT CASE p_kind || ':' || p_linea
    WHEN 'pedido_por_vencer:fati' THEN format('Hola %s, soy Fati de FyL. Tu pedido web está reservado y vence el %s. Para que lo despachemos, cerralo desde el botón. Si necesitás cambiar algo, respondeme por acá.', p_nombre, p_plazo)
    WHEN 'pedido_por_vencer:ani' THEN format('Hola %s, soy Ani de FyL. Su pedido web está reservado y vence el %s. Para que lo despachemos, ciérrelo desde el botón. Si necesita cambiar algo, respóndame por acá.', p_nombre, p_plazo)
    WHEN 'pedido_en_gracia:fati' THEN format('Hola %s, soy Fati de FyL. El plazo de tu pedido web terminó, pero lo tenemos reservado hasta hoy a las %s. ¿Lo despachamos? Respondeme por acá y lo cerramos, o hacelo desde el botón.', p_nombre, p_plazo)
    WHEN 'pedido_en_gracia:ani' THEN format('Hola %s, soy Ani de FyL. El plazo de su pedido web terminó, pero lo tenemos reservado hasta hoy a las %s. ¿Lo despachamos? Respóndame por acá y lo cerramos, o hágalo desde el botón.', p_nombre, p_plazo)
  END;
$$;

-- Pedidos a los que les toca aviso en p_ahora, con el motivo por el que alguno no sale.
CREATE FUNCTION public.fn_wa_pedidos_web_candidatas(p_ahora timestamptz DEFAULT now())
RETURNS TABLE (kind text, order_id uuid, order_number text, dismantle_at timestamptz, customer_name text,
               nombre text, phone_e164 text, channel_owner text, plazo text, motivo_exclusion text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
  WITH hoy AS (
    SELECT l.t::date AS d, l.t::time AS h
    FROM (SELECT p_ahora AT TIME ZONE 'America/Argentina/Buenos_Aires' AS t) l
  ),
  base AS (
    SELECT o.*, (o.dismantle_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date AS vence_d,
           c.full_name, c.province, c.city, c.whatsapp_invalid_at,
           public.fn_wa_phone_e164(c.phone) AS tel,
           coalesce(c.kanban_inbox_owner, s.linea_sin_asignar) AS linea,
           lower(trim(coalesce(t.name, ''))) AS transporte
    FROM public.orders o
    JOIN public.customers c ON c.id = o.customer_id
    CROSS JOIN public.wa_pedidos_web_settings s
    LEFT JOIN public.transports t ON t.id = o.transport_id
    WHERE o.status IN ('active', 'closing_soon')
      AND o.source = 'customer'
      AND NOT coalesce(o.local_deferred_pickup, false)
      AND o.dismantle_at > p_ahora - interval '24 hours'
      AND o.dismantle_at < p_ahora + interval '15 days'
  ),
  momento AS (
    SELECT CASE
        WHEN b.vence_d > hoy.d AND public.fn_is_business_day(hoy.d)
          AND public.fn_next_business_day(hoy.d + 1) >= b.vence_d
          AND hoy.h >= time '10:00' AND hoy.h < time '13:00' THEN 'pedido_por_vencer'
        WHEN b.vence_d = hoy.d - 1 AND extract(isodow FROM hoy.d) < 7
          AND NOT EXISTS (SELECT 1 FROM public.order_deadline_holidays f WHERE f.holiday_date = hoy.d)
          AND hoy.h >= time '09:00' AND hoy.h < time '12:00' THEN 'pedido_en_gracia'
      END AS k, b.*
    FROM base b CROSS JOIN hoy
  ),
  evaluado AS (
    SELECT m.*, CASE
      WHEN m.transporte IN ('retira local', 'retiro de local')
        OR public.fn_is_local_pickup_short_deadline_zone(m.province, m.city) THEN 'retira_en_local'
      WHEN m.tel IS NULL THEN 'telefono_invalido'
      WHEN m.whatsapp_invalid_at IS NOT NULL THEN 'whatsapp_invalido'
      WHEN coalesce(m.notes, '') ~ '"customer_requested_close"\s*:\s*true' THEN 'ya_pidio_cerrar'
      WHEN EXISTS (SELECT 1 FROM public.wa_bajas w WHERE w.phone_e164 = m.tel AND w.activa) THEN 'baja'
      -- El texto dice "reservado": tiene que ser cierto para todo lo que pidió.
      WHEN EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = m.id
                   AND i.status IN ('waiting', 'awaiting_apartado')) THEN 'tiene_productos_en_espera'
      WHEN NOT EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = m.id
                       AND i.status IN ('picked', 'reserved') AND i.quantity > 0) THEN 'sin_productos'
      WHEN EXISTS (SELECT 1 FROM public.admin_order_expiry_warn_sent a WHERE a.order_id = m.id
                   AND a.sent_at > p_ahora - interval '24 hours') THEN 'ya_le_escribio_el_equipo'
      -- El previo sale una vez por pedido; el de gracia, una vez por plazo (puede haber pedido prórroga).
      WHEN EXISTS (SELECT 1 FROM public.wa_outbox w WHERE w.order_id = m.id AND w.kind = m.k
                   AND (m.k = 'pedido_por_vencer' OR w.dismantle_at = m.dismantle_at)) THEN 'ya_encolado'
      END AS motivo
    FROM momento m WHERE m.k IS NOT NULL
  )
  SELECT e.k, e.id, e.order_number, e.dismantle_at, e.full_name,
         coalesce(public.fn_wa_nombre_pila(e.full_name), 'qué tal'), e.tel, e.linea,
         CASE e.k WHEN 'pedido_por_vencer' THEN public.fn_wa_format_deadline_es(e.dismantle_at)
           ELSE to_char(e.dismantle_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI') END,
         e.motivo
  FROM evaluado e
  ORDER BY e.dismantle_at, e.id;
$$;

CREATE FUNCTION public.rpc_wa_cron_enqueue_pedidos_web(p_ahora timestamptz DEFAULT now())
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE
  v_cfg public.wa_pedidos_web_settings%rowtype;
  v_dia timestamptz := date_trunc('day', p_ahora, 'America/Argentina/Buenos_Aires');
  v_cupo int;
  v_n int;
BEGIN
  SELECT * INTO v_cfg FROM public.wa_pedidos_web_settings WHERE id;
  IF v_cfg.modo = 'off' OR coalesce((SELECT mode FROM public.wa_settings WHERE id), 'off') = 'off' THEN
    RETURN json_build_object('ok', true, 'insertados', 0, 'motivo', 'apagado');
  END IF;
  SELECT greatest(0, v_cfg.tope_diario - count(*)) INTO v_cupo FROM public.wa_outbox
  WHERE kind IN ('pedido_por_vencer', 'pedido_en_gracia') AND status <> 'skipped' AND created_at >= v_dia;

  INSERT INTO public.wa_outbox (order_id, kind, dismantle_at, channel_owner, to_phone_e164, customer_name,
                                order_number, template_name, template_params, preview_text, status)
  SELECT x.order_id, x.kind, x.dismantle_at, x.channel_owner, x.phone_e164, x.customer_name, x.order_number,
         x.kind || '_' || x.channel_owner,
         jsonb_build_array(jsonb_build_object('name', 'nombre', 'text', x.nombre),
                           jsonb_build_object('name', 'plazo', 'text', x.plazo)),
         public.fn_wa_pedidos_web_texto(x.kind, x.channel_owner, x.nombre, x.plazo), 'queued'
  FROM (
    -- Un solo mensaje por teléfono aunque tenga dos pedidos.
    SELECT DISTINCT ON (c.phone_e164) c.* FROM public.fn_wa_pedidos_web_candidatas(p_ahora) c
    WHERE c.motivo_exclusion IS NULL
      AND (v_cfg.modo = 'live' OR EXISTS (SELECT 1 FROM unnest(v_cfg.telefonos_prueba) t
                                          WHERE public.fn_wa_phone_e164(t) = c.phone_e164))
      AND NOT EXISTS (SELECT 1 FROM public.wa_outbox w WHERE w.to_phone_e164 = c.phone_e164
                      AND w.kind IN ('pedido_por_vencer', 'pedido_en_gracia') AND w.created_at >= v_dia)
    ORDER BY c.phone_e164, c.dismantle_at
  ) x
  ORDER BY x.dismantle_at
  LIMIT v_cupo
  ON CONFLICT (order_id, kind, dismantle_at) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    PERFORM public.rpc_wa_dispatch_trigger();
  END IF;
  RETURN json_build_object('ok', true, 'modo', v_cfg.modo, 'insertados', v_n);
END $$;

-- La llama wa-dispatch justo antes de enviar. NULL = enviar; texto = descartar con ese motivo.
CREATE FUNCTION public.fn_wa_pedidos_web_revisar(p_outbox_id uuid, p_ahora timestamptz DEFAULT now())
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE
  v_row public.wa_outbox%rowtype;
  v_cfg public.wa_pedidos_web_settings%rowtype;
  v_order public.orders%rowtype;
BEGIN
  SELECT * INTO v_row FROM public.wa_outbox WHERE id = p_outbox_id;
  SELECT * INTO v_cfg FROM public.wa_pedidos_web_settings WHERE id;
  IF v_row.id IS NULL OR v_row.kind NOT IN ('pedido_por_vencer', 'pedido_en_gracia') THEN
    RETURN 'fila_invalida';
  END IF;
  IF v_cfg.modo = 'off' OR coalesce((SELECT mode FROM public.wa_settings WHERE id), 'off') = 'off' THEN
    RETURN 'apagado';
  END IF;
  IF EXISTS (SELECT 1 FROM public.wa_bajas b WHERE b.phone_e164 = v_row.to_phone_e164 AND b.activa) THEN
    RETURN 'baja';
  END IF;
  IF v_row.created_at < p_ahora - interval '3 hours' THEN
    RETURN 'demorado';
  END IF;
  -- En prueba alcanza con que sea un teléfono de prueba, para poder mandar una fila cargada a mano.
  IF v_cfg.modo = 'prueba' THEN
    RETURN CASE WHEN NOT EXISTS (SELECT 1 FROM unnest(v_cfg.telefonos_prueba) t
                                 WHERE public.fn_wa_phone_e164(t) = v_row.to_phone_e164)
                THEN 'no_es_telefono_de_prueba' END;
  END IF;
  SELECT * INTO v_order FROM public.orders WHERE id = v_row.order_id;
  IF v_order.status NOT IN ('active', 'closing_soon') THEN
    RETURN 'pedido_ya_resuelto';
  END IF;
  IF coalesce(v_order.notes, '') ~ '"customer_requested_close"\s*:\s*true' THEN
    RETURN 'ya_pidio_cerrar';
  END IF;
  IF v_order.dismantle_at IS DISTINCT FROM v_row.dismantle_at THEN
    RETURN 'cambio_el_plazo';
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_order_expiry_warn_sent a
             WHERE a.order_id = v_order.id AND a.sent_at >= v_row.created_at) THEN
    RETURN 'ya_le_escribio_el_equipo';
  END IF;
  RETURN NULL;
END $$;

-- Si firmamos como Fati o Ani y piden que les respondan, contesta la persona: 2 días sin bot (mismo criterio que 429).
DO $$
DECLARE
  v_fn regprocedure := 'public.rpc_wa_ai_pending_turns(timestamptz,integer,integer)';
  v_def text := pg_get_functiondef(v_fn);
  v_old text := 'AND w.kind LIKE ''reactivacion\_%''';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION '439: rpc_wa_ai_pending_turns cambió. No se aplicó nada.';
  END IF;
  EXECUTE replace(v_def, v_old, 'AND (w.kind LIKE ''reactivacion\_%'' OR (w.kind IN (''pedido_por_vencer'', ''pedido_en_gracia'') AND w.created_at >= li.received_at - interval ''2 days''))');
END $$;

REVOKE ALL ON FUNCTION public.fn_wa_pedidos_web_texto(text, text, text, text),
  public.fn_wa_pedidos_web_candidatas(timestamptz), public.rpc_wa_cron_enqueue_pedidos_web(timestamptz),
  public.fn_wa_pedidos_web_revisar(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_wa_pedidos_web_revisar(uuid, timestamptz) TO service_role;

-- 9:00 a 12:45 ART. La función decide qué toca; repetir no duplica.
SELECT cron.schedule('wa-pedidos-web-enqueue', '*/15 12-15 * * 1-6',
                     'SELECT public.rpc_wa_cron_enqueue_pedidos_web();');

NOTIFY pgrst, 'reload schema';
COMMIT;
