-- 438_order_close_price_lock.sql  (paquete único: esquema, reapertura y pedidos ya cerrados)
--
-- NEGOCIO CONFIRMADO (30/12/2026):
--  * En un pedido cerrado sin pagar queda fijo el precio del cierre. Si cambian los
--    productos sin reabrirlo (también los agregados) se recalcula con las promos
--    que regían al cierre.
--  * Si el pedido se reabre, lo que ya tenía CONSERVA el descuento, aunque la promo
--    haya terminado o cambiado.
--  * Lo que se agrega a un pedido reabierto va al precio del día y NO forma par con
--    lo que ya tenía.
--
-- Cómo: se guardan las REGLAS de las promos, no el monto. Al reabrir, las unidades
-- que tenía el pedido quedan congeladas como un grupo (producto, precio, cantidad)
-- con las reglas de su cierre; lo demás es otro grupo. Cada grupo arma sus pares
-- por separado. Se cuenta por producto y cantidad, no por renglón, porque separar
-- unidades borra el renglón y crea otros.
--
-- Rollback: 438_ROLLBACK_order_close_price_lock.sql
-- Todo o nada: si una guarda falla no queda nada aplicado.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- ---------------------------------------------------------------- 1. Guardas

DO $guard$
BEGIN
  -- Definición desplegada verificada el 30/12/2026 (o la de este mismo archivo).
  IF (SELECT md5(regexp_replace(prosrc, '\s+', '', 'g')) FROM pg_proc
      WHERE oid = 'public.fn_order_promo_discount(uuid)'::regprocedure)
     NOT IN ('85e1b2b4dea7e32ca2acda13ff002c09', '514b73c73f7ead20ab992c54136bb425')
  THEN
    RAISE EXCEPTION '438: fn_order_promo_discount cambió en la base; comparar con pg_get_functiondef antes de aplicar';
  END IF;

  -- Las reglas que se guardan para los ya cerrados son las de hoy: solo sirven si
  -- siguen siendo las que regían al cierre (una única promo, sin cambios desde el 19/12).
  IF EXISTS (
    SELECT 1 FROM public.promotions
    WHERE status = 'active'
      AND (id <> '3a4a995d-4d8a-4589-a55d-026a4c68b623'
           OR updated_at > timestamptz '2026-12-19 14:38:26+00')
  ) THEN
    RAISE EXCEPTION '438: las promos cambiaron desde que se armó la lista; revisar antes de aplicar';
  END IF;
END;
$guard$;

-- Foto de los totales antes del cambio: el paquete no puede mover ninguno.
CREATE TEMP TABLE _totales_antes ON COMMIT DROP AS
SELECT o.id, o.order_number, public.fn_order_canonical_total(o.id, o.notes) AS total
FROM public.orders o
WHERE o.status = 'closed';

-- ---------------------------------------------------------------- 2. Tabla

CREATE TABLE IF NOT EXISTS public.order_price_locks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  -- Reglas del último cierre.
  locked_at timestamptz NOT NULL DEFAULT now(),
  promo_rules jsonb NOT NULL,
  total_at_lock numeric NOT NULL,
  source text NOT NULL DEFAULT 'close',
  -- Grupos congelados por reaperturas: [{rules, as_of, items:[{variant_id, price, qty}]}]
  kept jsonb NOT NULL DEFAULT '[]'::jsonb,
  reopened_at timestamptz,
  -- Solo la usa el rollback.
  released_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS order_price_locks_vigente_idx
  ON public.order_price_locks (order_id)
  WHERE released_at IS NULL;

ALTER TABLE public.order_price_locks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS order_price_locks_admin_select ON public.order_price_locks;
CREATE POLICY order_price_locks_admin_select ON public.order_price_locks
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()));

-- Solo la escriben las funciones SECURITY DEFINER de abajo (y service_role).
REVOKE ALL ON public.order_price_locks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.order_price_locks TO authenticated;
GRANT ALL ON public.order_price_locks TO service_role;

-- ---------------------------------------------------------------- 3. Cálculo

CREATE OR REPLACE FUNCTION public.fn_current_promo_rules()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', pr.id,
        'promo_type', pr.promo_type,
        'fixed_amount', pr.fixed_amount,
        'start_date', pr.start_date,
        'end_date', pr.end_date,
        'items', coalesce(
          (SELECT jsonb_agg(jsonb_build_object('variant_id', pi.variant_id, 'product_id', pi.product_id))
             FROM public.promotion_items pi
            WHERE pi.promotion_id = pr.id),
          '[]'::jsonb
        )
      )
      ORDER BY pr.start_date, pr.id
    ),
    '[]'::jsonb
  )
  FROM public.promotions pr
  WHERE pr.status = 'active'
    AND pr.promo_type IN ('2x1', '2xMonto')
    AND (pr.promo_type <> '2xMonto' OR coalesce(pr.fixed_amount, 0) > 0);
$$;

-- Reparte las unidades del pedido entre los grupos congelados (grp 1..n, line =
-- posición dentro del grupo) y el resto (grp 0).
CREATE OR REPLACE FUNCTION public.fn_order_price_units(p_order_id uuid, p_kept jsonb)
RETURNS TABLE (
  grp integer, line integer, item_id uuid, variant_id uuid,
  price numeric, qty numeric, billable boolean, created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
#variable_conflict use_column
DECLARE
  v_ids uuid[];
  v_variants uuid[];
  v_rem numeric[];
  v_prices numeric[];
  v_billable boolean[];
  v_created timestamptz[];
  v_need numeric[];
  v_layer record;
  v_line record;
  v_pass integer;
  v_take numeric;
  v_i integer;
BEGIN
  -- Primero lo cobrable, para que un faltante no ocupe el lugar de otra unidad.
  SELECT
    array_agg(u.id ORDER BY u.no_billable, u.created_at, u.id),
    array_agg(u.variant_id ORDER BY u.no_billable, u.created_at, u.id),
    array_agg(u.quantity ORDER BY u.no_billable, u.created_at, u.id),
    array_agg(u.price ORDER BY u.no_billable, u.created_at, u.id),
    array_agg(NOT u.no_billable ORDER BY u.no_billable, u.created_at, u.id),
    array_agg(u.created_at ORDER BY u.no_billable, u.created_at, u.id)
  INTO v_ids, v_variants, v_rem, v_prices, v_billable, v_created
  FROM (
    SELECT oi.id, oi.variant_id, oi.quantity::numeric AS quantity,
           oi.price_snapshot::numeric AS price, oi.created_at,
           lower(trim(coalesce(oi.status, ''))) IN ('missing', 'expired') AS no_billable
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.variant_id IS NOT NULL
      AND lower(trim(coalesce(oi.status, ''))) <> 'cancelled'
      AND coalesce(oi.price_snapshot, 0) > 0
      AND coalesce(oi.quantity, 0) > 0
  ) u;

  IF v_ids IS NULL THEN
    RETURN;
  END IF;

  FOR v_layer IN
    SELECT t.value AS layer, t.ordinality::integer AS n
    FROM jsonb_array_elements(coalesce(p_kept, '[]'::jsonb)) WITH ORDINALITY t
  LOOP
    SELECT array_agg((t.value->>'qty')::numeric ORDER BY t.ordinality)
    INTO v_need
    FROM jsonb_array_elements(v_layer.layer->'items') WITH ORDINALITY t;

    -- Pasada 1: mismo producto y precio. Pasada 2: mismo producto (bajó el precio).
    FOR v_pass IN 1..2 LOOP
      FOR v_line IN
        SELECT (t.value->>'variant_id')::uuid AS variant_id,
               (t.value->>'price')::numeric AS price,
               t.ordinality::integer AS n
        FROM jsonb_array_elements(v_layer.layer->'items') WITH ORDINALITY t
        ORDER BY t.ordinality
      LOOP
        FOR v_i IN 1..array_length(v_ids, 1) LOOP
          EXIT WHEN v_need[v_line.n] <= 0;
          CONTINUE WHEN v_rem[v_i] <= 0
            OR v_variants[v_i] <> v_line.variant_id
            OR (v_pass = 1 AND v_prices[v_i] <> v_line.price);
          v_take := least(v_rem[v_i], v_need[v_line.n]);
          v_rem[v_i] := v_rem[v_i] - v_take;
          v_need[v_line.n] := v_need[v_line.n] - v_take;
          grp := v_layer.n; line := v_line.n; item_id := v_ids[v_i]; variant_id := v_variants[v_i];
          price := v_prices[v_i]; qty := v_take; billable := v_billable[v_i]; created_at := v_created[v_i];
          RETURN NEXT;
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;

  FOR v_i IN 1..array_length(v_ids, 1) LOOP
    CONTINUE WHEN v_rem[v_i] <= 0;
    grp := 0; line := 0; item_id := v_ids[v_i]; variant_id := v_variants[v_i];
    price := v_prices[v_i]; qty := v_rem[v_i]; billable := v_billable[v_i]; created_at := v_created[v_i];
    RETURN NEXT;
  END LOOP;
END;
$$;

-- Algoritmo de pares de la 430 sobre un grupo de unidades.
-- p_units: [{id, variant_id, qty, price, loaded}] en orden de carga.
CREATE OR REPLACE FUNCTION public.fn_promo_discount_units(p_units jsonb, p_rules jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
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
  v_amount numeric;
  v_discount numeric := 0;
  v_eligible boolean;
  v_lines jsonb := '[]'::jsonb;
  v_by_item jsonb := '{}'::jsonb;
BEGIN
  SELECT
    array_agg((t.value->>'id')::uuid ORDER BY t.ordinality),
    array_agg((t.value->>'variant_id')::uuid ORDER BY t.ordinality),
    array_agg((t.value->>'qty')::numeric ORDER BY t.ordinality),
    array_agg((t.value->>'price')::numeric ORDER BY t.ordinality),
    array_agg((t.value->>'loaded')::date ORDER BY t.ordinality)
  INTO v_ids, v_variants, v_remaining, v_prices, v_loaded
  FROM jsonb_array_elements(coalesce(p_units, '[]'::jsonb)) WITH ORDINALITY t;

  v_n := coalesce(array_length(v_ids, 1), 0);

  FOR v_promo IN
    SELECT r.id, r.promo_type, r.fixed_amount, r.start_date, r.end_date, r.items
    FROM jsonb_to_recordset(coalesce(p_rules, '[]'::jsonb))
      AS r(id uuid, promo_type text, fixed_amount numeric, start_date date, end_date date, items jsonb)
    ORDER BY r.start_date, r.id
  LOOP
    EXIT WHEN v_n = 0;
    v_qty := 0;
    FOR v_i IN 1..v_n LOOP
      IF v_remaining[v_i] > 0
         AND v_loaded[v_i] BETWEEN v_promo.start_date AND v_promo.end_date
         AND EXISTS (
           SELECT 1
           FROM jsonb_to_recordset(v_promo.items) AS pi(variant_id uuid, product_id uuid)
           JOIN public.product_variants pv
             ON pi.variant_id = pv.id
             OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
           WHERE pv.id = v_variants[v_i]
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
        FROM jsonb_to_recordset(v_promo.items) AS pi(variant_id uuid, product_id uuid)
        JOIN public.product_variants pv
          ON pi.variant_id = pv.id
          OR (pi.variant_id IS NULL AND pi.product_id = pv.product_id)
        WHERE pv.id = v_variants[v_i]
      ) INTO v_eligible;

      IF NOT v_eligible THEN
        CONTINUE;
      END IF;

      v_take := least(v_remaining[v_i], v_to_cover);
      v_covered := v_covered + v_take * v_prices[v_i];
      v_remaining[v_i] := v_remaining[v_i] - v_take;
      v_to_cover := v_to_cover - v_take;
      v_by_item := v_by_item || jsonb_build_object(
        v_ids[v_i]::text, coalesce((v_by_item->>(v_ids[v_i]::text))::numeric, 0) + v_take);
    END LOOP;

    IF v_to_cover > 0 THEN
      CONTINUE;
    END IF;

    IF v_promo.promo_type = '2x1' THEN
      v_promo_price := round(v_covered / 2);
    ELSE
      v_promo_price := round(v_pairs * v_promo.fixed_amount);
    END IF;

    v_amount := greatest(0, v_covered - v_promo_price);
    v_discount := v_discount + v_amount;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'promotion_id', v_promo.id, 'promo_type', v_promo.promo_type,
      'fixed_amount', v_promo.fixed_amount, 'pairs', v_pairs, 'amount', v_amount));
  END LOOP;

  RETURN jsonb_build_object('discount', v_discount, 'lines', v_lines, 'covered', v_by_item);
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_order_promo_detail(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_lock public.order_price_locks%ROWTYPE;
  v_kept jsonb := '[]'::jsonb;
  v_units jsonb;
  v_group integer;
  v_rules jsonb;
  v_as_of date;
  v_part jsonb;
  v_discount numeric := 0;
  v_lines jsonb := '[]'::jsonb;
  v_covered jsonb := '{}'::jsonb;
  v_entry record;
BEGIN
  SELECT * INTO v_lock
  FROM public.order_price_locks l
  WHERE l.order_id = p_order_id AND l.released_at IS NULL;
  IF FOUND THEN
    v_kept := v_lock.kept;
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY u.created_at, u.item_id), '[]'::jsonb)
  INTO v_units
  FROM public.fn_order_price_units(p_order_id, v_kept) u
  WHERE u.billable;

  FOR v_group IN 0..jsonb_array_length(v_kept) LOOP
    IF v_group > 0 THEN
      -- Congelado por una reapertura: reglas y fecha de su cierre.
      v_rules := v_kept->(v_group - 1)->'rules';
      v_as_of := (v_kept->(v_group - 1)->>'as_of')::date;
    ELSIF v_lock.id IS NOT NULL AND v_lock.reopened_at IS NULL THEN
      -- Cerrado: lo agregado sin reabrir entra con las promos del cierre.
      v_rules := v_lock.promo_rules;
      v_as_of := (v_lock.locked_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    ELSE
      -- Abierto, o agregado a un reabierto: promos del día.
      v_rules := public.fn_current_promo_rules();
      v_as_of := NULL;
    END IF;

    SELECT public.fn_promo_discount_units(
      coalesce(jsonb_agg(jsonb_build_object(
        'id', t.value->>'item_id',
        'variant_id', t.value->>'variant_id',
        'qty', t.value->'qty',
        'price', t.value->'price',
        -- least() ignora el NULL de un grupo abierto.
        'loaded', least(((t.value->>'created_at')::timestamptz
                          AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, v_as_of)
      ) ORDER BY t.ordinality), '[]'::jsonb),
      v_rules)
    INTO v_part
    FROM jsonb_array_elements(v_units) WITH ORDINALITY t
    WHERE (t.value->>'grp')::integer = v_group;

    v_discount := v_discount + (v_part->>'discount')::numeric;
    v_lines := v_lines || (v_part->'lines');
    FOR v_entry IN SELECT * FROM jsonb_each_text(v_part->'covered') LOOP
      v_covered := v_covered || jsonb_build_object(
        v_entry.key, coalesce((v_covered->>v_entry.key)::numeric, 0) + v_entry.value::numeric);
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'discount', greatest(0, round(v_discount, 2)), 'lines', v_lines, 'covered', v_covered);
END;
$$;

-- La que usa el total de todos los pedidos. Conserva sus permisos.
CREATE OR REPLACE FUNCTION public.fn_order_promo_discount(p_order_id uuid)
RETURNS numeric
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  RETURN (public.fn_order_promo_detail(p_order_id)->>'discount')::numeric;
END;
$function$;

-- Para la caja de Retiro: no recalcular en el navegador los grupos congelados.
CREATE OR REPLACE FUNCTION public.rpc_order_promo_detail(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Solo administradores';
  END IF;
  RETURN public.fn_order_promo_detail(p_order_id);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_current_promo_rules() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_order_price_units(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_promo_discount_units(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_order_promo_detail(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_order_promo_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_order_promo_detail(uuid) TO authenticated;

-- ---------------------------------------------------------------- 4. Cierre y reapertura

CREATE OR REPLACE FUNCTION public.trg_orders_price_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_closed constant text[] := ARRAY['closed', 'sent', 'devolución', 'devolucion'];
  v_new text := lower(trim(coalesce(NEW.status, '')));
  v_old text := '';
  v_lock public.order_price_locks%ROWTYPE;
  v_items jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_old := lower(trim(coalesce(OLD.status, '')));
  END IF;

  IF v_new = ANY (v_closed) AND NOT v_old = ANY (v_closed) THEN
    -- Vuelve a cerrar un reabierto: lo agregado queda con las promos de este cierre.
    UPDATE public.order_price_locks
       SET promo_rules = public.fn_current_promo_rules(), locked_at = now(), reopened_at = NULL
     WHERE order_id = NEW.id AND released_at IS NULL AND reopened_at IS NOT NULL;

    INSERT INTO public.order_price_locks (order_id, promo_rules, total_at_lock)
    VALUES (NEW.id, public.fn_current_promo_rules(), 0)
    ON CONFLICT (order_id) WHERE released_at IS NULL DO NOTHING;

    UPDATE public.order_price_locks
       SET total_at_lock = public.fn_order_canonical_total(NEW.id, NEW.notes)
     WHERE order_id = NEW.id AND released_at IS NULL;

  ELSIF v_old = ANY (v_closed) AND NOT v_new = ANY (v_closed) THEN
    -- Cerrados con cobro anteriores a esta migración: no tienen fila todavía.
    INSERT INTO public.order_price_locks (order_id, locked_at, promo_rules, total_at_lock, source)
    VALUES (NEW.id, coalesce(OLD.closed_at, now()), public.fn_current_promo_rules(),
            coalesce(OLD.total_amount, 0), 'reopen')
    ON CONFLICT (order_id) WHERE released_at IS NULL DO NOTHING;

    SELECT * INTO v_lock
    FROM public.order_price_locks
    WHERE order_id = NEW.id AND released_at IS NULL
    FOR UPDATE;

    IF v_lock.reopened_at IS NULL THEN
      SELECT jsonb_agg(jsonb_build_object('variant_id', g.variant_id, 'price', g.price, 'qty', g.qty)
                       ORDER BY g.variant_id, g.price)
      INTO v_items
      FROM (
        SELECT u.variant_id, u.price, sum(u.qty) AS qty
        FROM public.fn_order_price_units(NEW.id, v_lock.kept) u
        WHERE u.grp = 0
        GROUP BY u.variant_id, u.price
      ) g;

      UPDATE public.order_price_locks
         SET kept = CASE WHEN v_items IS NULL THEN kept ELSE kept || jsonb_build_array(jsonb_build_object(
                      'rules', v_lock.promo_rules,
                      'as_of', (v_lock.locked_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
                      'items', v_items)) END,
             reopened_at = now()
       WHERE id = v_lock.id;
    END IF;

    PERFORM public.fn_order_sync_total(NEW.id);
  END IF;

  RETURN NULL;
END;
$$;

-- Lo quitado de un grupo congelado no vuelve: si después se agrega el mismo
-- producto, va al precio del día.
CREATE OR REPLACE FUNCTION public.fn_order_price_layers_shrink(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_lock public.order_price_locks%ROWTYPE;
  v_kept jsonb;
BEGIN
  SELECT * INTO v_lock
  FROM public.order_price_locks
  WHERE order_id = p_order_id AND released_at IS NULL AND kept <> '[]'::jsonb
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  WITH u AS (
    SELECT * FROM public.fn_order_price_units(p_order_id, v_lock.kept) x WHERE x.grp > 0
  )
  SELECT jsonb_agg(
           jsonb_set(l.value, '{items}', coalesce((
             SELECT jsonb_agg(jsonb_set(i.value, '{qty}', to_jsonb(s.qty)) ORDER BY i.ordinality)
             FROM jsonb_array_elements(l.value->'items') WITH ORDINALITY i
             CROSS JOIN LATERAL (
               SELECT sum(u.qty) AS qty FROM u
               WHERE u.grp = l.ordinality AND u.line = i.ordinality
             ) s
             WHERE s.qty > 0
           ), '[]'::jsonb))
           ORDER BY l.ordinality)
  INTO v_kept
  FROM jsonb_array_elements(v_lock.kept) WITH ORDINALITY l;

  IF v_kept IS DISTINCT FROM v_lock.kept THEN
    UPDATE public.order_price_locks SET kept = v_kept WHERE id = v_lock.id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_order_items_price_layers()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
BEGIN
  PERFORM public.fn_order_price_layers_shrink(OLD.order_id);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_orders_price_lock() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_order_price_layers_shrink(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_order_items_price_layers() FROM PUBLIC, anon, authenticated;

-- El nombre importa: corre antes que los demás AFTER de orders (alfabético), así
-- el total que se sincroniza al cerrar ya usa las reglas fijadas.
DROP TRIGGER IF EXISTS trg_orders_a_price_lock ON public.orders;
CREATE TRIGGER trg_orders_a_price_lock
  AFTER INSERT OR UPDATE OF status ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_orders_price_lock();

-- Diferido: separar unidades borra y vuelve a insertar en la misma transacción.
DROP TRIGGER IF EXISTS trg_order_items_price_layers ON public.order_items;
CREATE CONSTRAINT TRIGGER trg_order_items_price_layers
  AFTER DELETE OR UPDATE OF quantity, status, variant_id ON public.order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_order_items_price_layers();

-- ---------------------------------------------------------------- 5. Ya cerrados

CREATE TEMP TABLE _lock_expected (order_number text PRIMARY KEY, expected numeric NOT NULL) ON COMMIT DROP;

-- >>> LISTA (lo único que se ajusta al ejecutar, con la consulta previa)
INSERT INTO _lock_expected VALUES
  ('A56377',91500), ('A56380',372600), ('A56383',101300), ('A56384',88400), ('A56385',164800),
  ('A56449',299700), ('A56461',43800), ('A56462',161500), ('A56463',90000), ('A56466',54800),
  ('A56471',54500), ('A56515',154400), ('A56520',115500), ('A56681',187800), ('A56718',92000),
  ('A60452',44500), ('A60494',296500), ('A60513',148900), ('A60575',38000), ('A60607',293800),
  ('A60620',182400), ('A60687',12000), ('A60692',93500), ('A60707',362400), ('A60742',194500),
  ('A60751',447200), ('A60766',57700), ('A60774',158300), ('A60784',22000);
-- <<< FIN DE LA LISTA

DO $$
DECLARE
  v_bad text;
BEGIN
  -- Listados que ya no están 'closed' (despachados) se saltean.
  INSERT INTO public.order_price_locks (order_id, locked_at, promo_rules, total_at_lock, source)
  SELECT o.id, coalesce(o.closed_at, now()), public.fn_current_promo_rules(), e.expected, 'backfill'
  FROM _lock_expected e
  JOIN public.orders o ON o.order_number = e.order_number
  WHERE o.status = 'closed'
  ON CONFLICT (order_id) WHERE released_at IS NULL DO NOTHING;

  SELECT string_agg(format('%s esperado %s, da %s', o.order_number, e.expected,
                           public.fn_order_canonical_total(o.id, o.notes)), '; ')
  INTO v_bad
  FROM _lock_expected e
  JOIN public.orders o ON o.order_number = e.order_number
  WHERE o.status = 'closed'
    AND public.fn_order_canonical_total(o.id, o.notes) IS DISTINCT FROM e.expected;

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '438: totales distintos de lo aprobado: %', v_bad;
  END IF;

  SELECT string_agg(o.order_number, ', ' ORDER BY o.order_number)
  INTO v_bad
  FROM public.orders o
  WHERE o.status = 'closed'
    AND NOT EXISTS (SELECT 1 FROM _lock_expected e WHERE e.order_number = o.order_number)
    AND NOT EXISTS (SELECT 1 FROM public.order_price_locks l
                    WHERE l.order_id = o.id AND l.released_at IS NULL)
    AND coalesce(o.invoice_status, '') <> 'approved'
    AND coalesce(o.notes, '') NOT LIKE '%"local_pickup_fulfilled_at"%'
    AND NOT EXISTS (SELECT 1 FROM public.admin_order_payment_pending p
                    WHERE p.order_id = o.id AND p.confirmed_at IS NOT NULL);

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '438: cerrados sin cobro que no están en la lista aprobada: %', v_bad;
  END IF;

  SELECT string_agg(format('%s pasa de %s a %s', a.order_number, a.total,
                           public.fn_order_canonical_total(o.id, o.notes)), '; ')
  INTO v_bad
  FROM _totales_antes a
  JOIN public.orders o ON o.id = a.id
  WHERE public.fn_order_canonical_total(o.id, o.notes) IS DISTINCT FROM a.total;

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '438: el cambio movería totales de pedidos cerrados: %', v_bad;
  END IF;
END;
$$;

COMMIT;
