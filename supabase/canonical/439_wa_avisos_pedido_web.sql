-- 439 — Dos avisos de WhatsApp para pedidos web con envío que están por caerse. SE INSTALA APAGADO.
--
--   pedido_por_vencer  último día hábil antes del plazo, desde las 10:00
--   pedido_en_gracia   primera mañana de atención después del plazo (lunes a sábado, no feriado), desde las 10:00
--                      (plantilla _final_ si la clienta ya usó su única prórroga)
--
-- Interruptor propio: wa_pedidos_web_settings.modo = off | prueba | live. No usa wa_settings.enabled_kinds ni las
-- plantillas pedido_plazo_* (hablan de mínimo 4 y enlazan al sitio de pruebas), pero si wa_settings.mode = 'off'
-- tampoco sale nada.
-- Requiere 438 (cerrar durante la gracia), las seis plantillas aprobadas, el bot preparado para estos chats
-- (fn_wa_aviso_pedido_vigente) y wa-dispatch con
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

-- p_plantilla es el nombre de la plantilla en Meta. p_dia solo se usa en el primer aviso ("mañana", "el lunes").
CREATE FUNCTION public.fn_wa_pedidos_web_texto(p_plantilla text, p_nombre text, p_dia text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT replace(replace(CASE p_plantilla
    WHEN 'pedido_por_vencer_fati' THEN '¡Hola {{nombre}}! Soy Fati de FyL 👋 Falta solo tu confirmación para que preparemos tu pedido y salga para allá 📦 Te lo guardamos hasta {{dia}}, así no perdés los modelos y talles que elegiste. ¿Lo enviamos?'
    WHEN 'pedido_por_vencer_ani' THEN '¡Hola {{nombre}}! Soy Ani de FyL 👋 Falta solo su confirmación para que preparemos su pedido y salga para allá 📦 Se lo guardamos hasta {{dia}}, así no pierde los modelos y talles que eligió. ¿Lo enviamos?'
    WHEN 'pedido_en_gracia_fati' THEN 'Hola {{nombre}}, soy Fati de FyL. Tu pedido venció, pero todavía no lo desarmamos. ¿Te lo enviamos o preferís que lo desarmemos? Si necesitás un día más, podés pedirlo desde tu cuenta. También podés responderme por acá.'
    WHEN 'pedido_en_gracia_ani' THEN 'Hola {{nombre}}, soy Ani de FyL. Su pedido venció, pero todavía no lo desarmamos. ¿Se lo enviamos o prefiere que lo desarmemos? Si necesita un día más, puede pedirlo desde su cuenta. También puede responderme por acá.'
    WHEN 'pedido_en_gracia_final_fati' THEN 'Hola {{nombre}}, soy Fati de FyL. Tu pedido venció, pero todavía no lo desarmamos. ¿Te lo enviamos o preferís que lo desarmemos? Respondeme por acá o confirmalo desde tu cuenta.'
    WHEN 'pedido_en_gracia_final_ani' THEN 'Hola {{nombre}}, soy Ani de FyL. Su pedido venció, pero todavía no lo desarmamos. ¿Se lo enviamos o prefiere que lo desarmemos? Respóndame por acá o confírmelo desde su cuenta.'
  END, '{{nombre}}', p_nombre), '{{dia}}', coalesce(p_dia, ''));
$$;

-- Pedidos a los que les toca aviso en p_ahora, con el motivo por el que alguno no sale.
CREATE FUNCTION public.fn_wa_pedidos_web_candidatas(p_ahora timestamptz DEFAULT now())
RETURNS TABLE (kind text, order_id uuid, order_number text, dismantle_at timestamptz, customer_name text,
               nombre text, phone_e164 text, channel_owner text, plantilla text, dia text, motivo_exclusion text)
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
      AND o.dismantle_at > p_ahora - interval '15 days'
      AND o.dismantle_at < p_ahora + interval '15 days'
  ),
  momento AS (
    SELECT CASE
        WHEN b.vence_d > hoy.d AND public.fn_is_business_day(hoy.d)
          AND public.fn_next_business_day(hoy.d + 1) >= b.vence_d
          AND hoy.h >= time '10:00' AND hoy.h < time '13:00' THEN 'pedido_por_vencer'
        WHEN b.vence_d < hoy.d AND public.fn_order_grace_notice_day(b.vence_d) = hoy.d
          AND hoy.h >= time '10:00' AND hoy.h < time '13:00' THEN 'pedido_en_gracia'
      END AS k, hoy.d AS hoy_d, b.*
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
         e.k || CASE WHEN e.k = 'pedido_en_gracia' AND public.fn_wa_customer_24h_uses(e.notes) >= 1
                     THEN '_final_' ELSE '_' END || e.linea,
         CASE WHEN e.k = 'pedido_por_vencer' THEN CASE e.vence_d - e.hoy_d WHEN 1 THEN 'mañana'
           ELSE 'el ' || (ARRAY['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'])[extract(isodow FROM e.vence_d)::int]
         END END,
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
         x.plantilla,
         jsonb_build_array(jsonb_build_object('name', 'nombre', 'text', x.nombre))
           || CASE WHEN x.dia IS NULL THEN '[]'::jsonb
                   ELSE jsonb_build_array(jsonb_build_object('name', 'dia', 'text', x.dia)) END,
         public.fn_wa_pedidos_web_texto(x.plantilla, x.nombre, x.dia), 'queued'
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

-- Para el bot: último aviso enviado a ese teléfono en los últimos 2 días. Cero filas = no hay aviso vigente.
CREATE FUNCTION public.fn_wa_aviso_pedido_vigente(p_phone text, p_ahora timestamptz DEFAULT now())
RETURNS TABLE (kind text, order_id uuid, enviado_at timestamptz, order_status text, sigue_reservado boolean,
               puede_pedir_prorroga boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT w.kind, o.id, w.sent_at, o.status,
         -- Un pedido expired conserva el stock hasta que el equipo lo desarma (ahí se borra y no hay fila).
         o.status IN ('active', 'closing_soon', 'expired'),
         -- Mismas condiciones que rpc_customer_request_order_extension_24h.
         o.status IN ('active', 'closing_soon') AND p_ahora >= o.dismantle_at
           AND public.fn_wa_customer_24h_uses(o.notes) = 0
           AND NOT public.fn_is_local_pickup_short_deadline_zone(c.province, c.city)
  FROM public.wa_outbox w
  JOIN public.orders o ON o.id = w.order_id
  JOIN public.customers c ON c.id = o.customer_id
  WHERE w.to_phone_e164 = public.fn_wa_phone_e164(p_phone)
    AND w.kind IN ('pedido_por_vencer', 'pedido_en_gracia')
    AND w.status IN ('sent', 'delivered', 'read')
    AND w.sent_at >= p_ahora - interval '2 days'
  ORDER BY w.sent_at DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.fn_wa_pedidos_web_texto(text, text, text),
  public.fn_wa_aviso_pedido_vigente(text, timestamptz),
  public.fn_wa_pedidos_web_candidatas(timestamptz), public.rpc_wa_cron_enqueue_pedidos_web(timestamptz),
  public.fn_wa_pedidos_web_revisar(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_wa_pedidos_web_revisar(uuid, timestamptz),
  public.fn_wa_aviso_pedido_vigente(text, timestamptz) TO service_role;

-- 10:00 a 12:45 ART. La función decide qué toca; repetir no duplica.
SELECT cron.schedule('wa-pedidos-web-enqueue', '*/15 13-15 * * 1-6',
                     'SELECT public.rpc_wa_cron_enqueue_pedidos_web();');

NOTIFY pgrst, 'reload schema';
COMMIT;
