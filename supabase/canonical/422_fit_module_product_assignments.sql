-- 422_fit_module_product_assignments.sql
--
-- Fases 4–5 — Asignación de calces a productos + equivalencias de numeración.
-- Aditivo sobre 421. No toca variant_sizes.size existentes, stock, SKU, QR,
-- carritos, pedidos ni products.size_chart_id / publicaciones ML.
-- No crea guías públicas (Fase 6).
--
-- analysis_id es OPCIONAL: se puede asignar perfil/config sin análisis nuevo.
-- Rollback: 422_ROLLBACK_fit_module_product_assignments.sql
--
-- Seguridad: RLS on sin policies abiertas; GRANT mínimo service_role;
-- RPC SECURITY DEFINER con has_permission(products, view|edit).

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0) Prerrequisitos 421
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF to_regclass('public.size_families') IS NULL
     OR to_regclass('public.size_analyses') IS NULL THEN
    RAISE EXCEPTION '422 requiere migración 421 (size_families / size_analyses)';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1) Configuraciones reutilizables (tabla/perfil sin análisis)
-- ---------------------------------------------------------------------------

CREATE TABLE public.fit_reusable_configs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               text NOT NULL,
  name               text NOT NULL,
  family_id          uuid NOT NULL REFERENCES public.size_families(id) ON DELETE RESTRICT,
  profile_code       text NOT NULL,
  numbering_policy   text NOT NULL DEFAULT 'keep_original',
  suggested_shift    smallint NOT NULL DEFAULT 0,
  shoe_type          text,
  base_type          text NOT NULL DEFAULT 'individual',
  reference_status   text NOT NULL DEFAULT 'provisional',
  notes              text,
  status             text NOT NULL DEFAULT 'active',
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fit_reusable_configs_code_check
    CHECK (code = lower(btrim(code)) AND char_length(code) BETWEEN 2 AND 60),
  CONSTRAINT fit_reusable_configs_name_check
    CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
  CONSTRAINT fit_reusable_configs_profile_check
    CHECK (profile_code = ANY (ARRAY['A'::text, 'B'::text, 'C'::text, 'D'::text])),
  CONSTRAINT fit_reusable_configs_policy_check
    CHECK (numbering_policy = ANY (ARRAY[
      'keep_original'::text,
      'commercial_corrected'::text,
      'shared_base'::text
    ])),
  CONSTRAINT fit_reusable_configs_shift_check
    CHECK (suggested_shift BETWEEN -4 AND 4),
  CONSTRAINT fit_reusable_configs_shoe_type_check
    CHECK (shoe_type IS NULL OR shoe_type IN ('abierto', 'cerrado')),
  CONSTRAINT fit_reusable_configs_base_type_check
    CHECK (base_type IN ('individual', 'compartida')),
  CONSTRAINT fit_reusable_configs_ref_status_check
    CHECK (reference_status IN ('provisional', 'calibrated', 'sin_referencia')),
  CONSTRAINT fit_reusable_configs_status_check
    CHECK (status IN ('active', 'retired')),
  CONSTRAINT fit_reusable_configs_notes_check
    CHECK (notes IS NULL OR char_length(notes) <= 1000),
  CONSTRAINT fit_reusable_configs_code_unique UNIQUE (code)
);

COMMENT ON TABLE public.fit_reusable_configs IS
  'canonical:422 Configuración reutilizable de calce (perfil + política) sin exigir análisis.';

CREATE INDEX ix_fit_reusable_configs_family
  ON public.fit_reusable_configs (family_id)
  WHERE status = 'active';

-- ---------------------------------------------------------------------------
-- 2) Asignación efectiva al producto (1 activa por producto)
-- ---------------------------------------------------------------------------

CREATE TABLE public.product_fit_assignments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id           uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  family_id            uuid NOT NULL REFERENCES public.size_families(id) ON DELETE RESTRICT,
  profile_code         text,
  reusable_config_id   uuid REFERENCES public.fit_reusable_configs(id) ON DELETE SET NULL,
  analysis_id          uuid REFERENCES public.size_analyses(id) ON DELETE SET NULL,
  numbering_policy     text NOT NULL DEFAULT 'keep_original',
  suggested_shift      smallint NOT NULL DEFAULT 0,
  reference_status     text NOT NULL DEFAULT 'provisional',
  source               text NOT NULL,
  reason               text,
  assigned_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  assigned_at          timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_fit_assignments_product_unique UNIQUE (product_id),
  CONSTRAINT product_fit_assignments_profile_check
    CHECK (profile_code IS NULL OR profile_code = ANY (ARRAY['A'::text, 'B'::text, 'C'::text, 'D'::text])),
  CONSTRAINT product_fit_assignments_policy_check
    CHECK (numbering_policy = ANY (ARRAY[
      'keep_original'::text,
      'commercial_corrected'::text,
      'shared_base'::text
    ])),
  CONSTRAINT product_fit_assignments_shift_check
    CHECK (suggested_shift BETWEEN -4 AND 4),
  CONSTRAINT product_fit_assignments_ref_status_check
    CHECK (reference_status IN ('provisional', 'calibrated', 'sin_referencia')),
  CONSTRAINT product_fit_assignments_source_check
    CHECK (source = ANY (ARRAY[
      'direct_profile'::text,
      'reusable_config'::text,
      'analysis'::text,
      'manual'::text
    ])),
  CONSTRAINT product_fit_assignments_reason_check
    CHECK (reason IS NULL OR char_length(reason) <= 1000),
  CONSTRAINT product_fit_assignments_has_basis_check
    CHECK (
      profile_code IS NOT NULL
      OR reusable_config_id IS NOT NULL
      OR analysis_id IS NOT NULL
    )
);

COMMENT ON TABLE public.product_fit_assignments IS
  'canonical:422 Asignación FYL de calce a producto. Independiente de products.size_chart_id (ML). analysis_id opcional.';

CREATE INDEX ix_product_fit_assignments_family
  ON public.product_fit_assignments (family_id);

CREATE INDEX ix_product_fit_assignments_analysis
  ON public.product_fit_assignments (analysis_id)
  WHERE analysis_id IS NOT NULL;

CREATE INDEX ix_product_fit_assignments_config
  ON public.product_fit_assignments (reusable_config_id)
  WHERE reusable_config_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3) Eventos de asignación (trazabilidad / reasignación)
-- ---------------------------------------------------------------------------

CREATE TABLE public.product_fit_assignment_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  assignment_id   uuid REFERENCES public.product_fit_assignments(id) ON DELETE SET NULL,
  event_type      text NOT NULL,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_fit_assignment_events_type_check
    CHECK (event_type = ANY (ARRAY[
      'assigned'::text,
      'reassigned'::text,
      'cleared'::text,
      'labels_saved'::text,
      'bulk_assigned'::text,
      'bulk_skipped'::text
    ]))
);

CREATE INDEX ix_product_fit_assignment_events_product_created
  ON public.product_fit_assignment_events (product_id, created_at DESC);

COMMENT ON TABLE public.product_fit_assignment_events IS
  'canonical:422 Auditoría de asignaciones/reasignaciones de calce FYL.';

-- ---------------------------------------------------------------------------
-- 4) Equivalencias comercial ↔ fábrica (product_size_labels)
-- ---------------------------------------------------------------------------

CREATE TABLE public.product_size_labels (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id         uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  commercial_size    text NOT NULL,
  factory_size       text NOT NULL,
  numbering_policy   text NOT NULL,
  created_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_size_labels_commercial_check
    CHECK (char_length(btrim(commercial_size)) BETWEEN 1 AND 20),
  CONSTRAINT product_size_labels_factory_check
    CHECK (char_length(btrim(factory_size)) BETWEEN 1 AND 20),
  CONSTRAINT product_size_labels_policy_check
    CHECK (numbering_policy = ANY (ARRAY[
      'keep_original'::text,
      'commercial_corrected'::text,
      'shared_base'::text
    ])),
  CONSTRAINT product_size_labels_product_commercial_unique
    UNIQUE (product_id, commercial_size)
);

COMMENT ON TABLE public.product_size_labels IS
  'canonical:422 Equivalencia talle comercial (variant_sizes.size) ↔ talle marcado en fábrica. Informativo; no es segundo ID de stock.';

CREATE INDEX ix_product_size_labels_product
  ON public.product_size_labels (product_id);

-- ---------------------------------------------------------------------------
-- 5) Vínculo opcional análisis → chart ML (solo acción explícita; sin auto)
-- ---------------------------------------------------------------------------

CREATE TABLE public.size_analysis_charts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id     uuid NOT NULL REFERENCES public.size_analyses(id) ON DELETE CASCADE,
  size_chart_id   uuid NOT NULL REFERENCES public.size_charts(id) ON DELETE RESTRICT,
  link_status     text NOT NULL DEFAULT 'draft',
  notes           text,
  created_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT size_analysis_charts_status_check
    CHECK (link_status IN ('draft', 'linked', 'rejected')),
  CONSTRAINT size_analysis_charts_unique UNIQUE (analysis_id, size_chart_id),
  CONSTRAINT size_analysis_charts_notes_check
    CHECK (notes IS NULL OR char_length(notes) <= 1000)
);

COMMENT ON TABLE public.size_analysis_charts IS
  'canonical:422 Vínculo explícito análisis FYL ↔ size_charts ML. Nunca automático al asignar calce.';

-- ---------------------------------------------------------------------------
-- 6) RLS + GRANTs
-- ---------------------------------------------------------------------------

ALTER TABLE public.fit_reusable_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_fit_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_fit_assignment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_size_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.size_analysis_charts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.fit_reusable_configs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.product_fit_assignments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.product_fit_assignment_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.product_size_labels FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.size_analysis_charts FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.fit_reusable_configs TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_fit_assignments TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_fit_assignment_events TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_size_labels TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.size_analysis_charts TO service_role;

-- ---------------------------------------------------------------------------
-- 7) Helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_fit_module_assert_permission(p_action text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT coalesce(public.has_permission(v_uid, 'products', p_action), false) THEN
    RAISE EXCEPTION 'FIT_MODULE_FORBIDDEN: no tenés permiso para % el módulo de talles/calces.',
      CASE p_action WHEN 'view' THEN 'ver' WHEN 'edit' THEN 'editar' ELSE 'usar' END
      USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_fit_shift_size_label(p_label text, p_shift integer)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_raw text := btrim(coalesce(p_label, ''));
  v_parts text[];
  v_n numeric;
  v_a numeric;
  v_b numeric;
  v_shift integer := coalesce(p_shift, 0);
BEGIN
  IF v_raw = '' THEN
    RETURN NULL;
  END IF;
  IF v_shift = 0 THEN
    RETURN v_raw;
  END IF;
  IF position('/' in v_raw) > 0 THEN
    v_parts := string_to_array(replace(v_raw, ' ', ''), '/');
    IF array_length(v_parts, 1) <> 2 THEN
      RETURN NULL;
    END IF;
    v_a := replace(v_parts[1], ',', '.')::numeric + v_shift;
    v_b := replace(v_parts[2], ',', '.')::numeric + v_shift;
    RETURN trim(trailing '.' from trim(trailing '0' from to_char(v_a, 'FM999990.99')))
      || '/' ||
      trim(trailing '.' from trim(trailing '0' from to_char(v_b, 'FM999990.99')));
  END IF;
  BEGIN
    v_n := replace(v_raw, ',', '.')::numeric + v_shift;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
  RETURN trim(trailing '.' from trim(trailing '0' from to_char(v_n, 'FM999990.99')));
END;
$$;

REVOKE ALL ON FUNCTION public.fn_fit_shift_size_label(text, integer) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8) RPC: buscar productos para asignación
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_search_products_for_fit(p_query text, p_limit integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_q text := lower(btrim(coalesce(p_query, '')));
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_like text;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');
  IF char_length(v_q) < 1 THEN
    RETURN '[]'::jsonb;
  END IF;
  v_like := '%' || v_q || '%';

  RETURN coalesce((
    SELECT jsonb_agg(row_to_json(q)::jsonb)
    FROM (
      SELECT
        p.id,
        p.name,
        p.handle,
        p.category,
        p.size_chart_id,
        pfa.profile_code AS fit_profile_code,
        pfa.numbering_policy AS fit_numbering_policy,
        pfa.suggested_shift AS fit_suggested_shift,
        pfa.reference_status AS fit_reference_status,
        pfa.analysis_id AS fit_analysis_id,
        pfa.source AS fit_source,
        (
          SELECT coalesce(jsonb_agg(DISTINCT vs.size ORDER BY vs.size), '[]'::jsonb)
          FROM public.product_variants pv
          JOIN public.variant_sizes vs ON vs.variant_id = pv.id
          WHERE pv.product_id = p.id
        ) AS commercial_sizes,
        (
          SELECT coalesce(jsonb_agg(DISTINCT vs.sku) FILTER (WHERE vs.sku IS NOT NULL AND vs.sku <> ''), '[]'::jsonb)
          FROM public.product_variants pv
          JOIN public.variant_sizes vs ON vs.variant_id = pv.id
          WHERE pv.product_id = p.id
        ) AS skus
      FROM public.products p
      LEFT JOIN public.product_fit_assignments pfa ON pfa.product_id = p.id
      WHERE
        lower(coalesce(p.name, '')) LIKE v_like
        OR lower(coalesce(p.handle, '')) LIKE v_like
        OR lower(coalesce(p.category, '')) LIKE v_like
        OR p.id::text = v_q
        OR EXISTS (
          SELECT 1
          FROM public.product_variants pv
          JOIN public.variant_sizes vs ON vs.variant_id = pv.id
          WHERE pv.product_id = p.id
            AND (
              lower(coalesce(vs.sku, '')) LIKE v_like
              OR lower(coalesce(vs.size, '')) = v_q
            )
        )
      ORDER BY p.name
      LIMIT v_limit
    ) q
  ), '[]'::jsonb);
END;
$$;

-- ---------------------------------------------------------------------------
-- 9) RPC: detalle fit de un producto
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_get_product_fit(p_product_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_prod public.products%ROWTYPE;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: product_id requerido' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_prod FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIT_MODULE_PRODUCT: producto no encontrado' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'product', jsonb_build_object(
      'id', v_prod.id,
      'name', v_prod.name,
      'handle', v_prod.handle,
      'category', v_prod.category,
      'size_chart_id', v_prod.size_chart_id
    ),
    'assignment', (
      SELECT to_jsonb(a) || jsonb_build_object(
        'family_code', f.code,
        'family_name', f.name,
        'config_code', c.code,
        'config_name', c.name
      )
      FROM public.product_fit_assignments a
      JOIN public.size_families f ON f.id = a.family_id
      LEFT JOIN public.fit_reusable_configs c ON c.id = a.reusable_config_id
      WHERE a.product_id = p_product_id
    ),
    'labels', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'commercial_size', l.commercial_size,
        'factory_size', l.factory_size,
        'numbering_policy', l.numbering_policy,
        'differs', l.commercial_size IS DISTINCT FROM l.factory_size
      ) ORDER BY l.commercial_size)
      FROM public.product_size_labels l
      WHERE l.product_id = p_product_id
    ), '[]'::jsonb),
    'commercial_sizes', coalesce((
      SELECT jsonb_agg(DISTINCT vs.size ORDER BY vs.size)
      FROM public.product_variants pv
      JOIN public.variant_sizes vs ON vs.variant_id = pv.id
      WHERE pv.product_id = p_product_id
    ), '[]'::jsonb),
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'event_type', e.event_type,
        'payload', e.payload,
        'actor_id', e.actor_id,
        'created_at', e.created_at
      ) ORDER BY e.created_at DESC)
      FROM (
        SELECT * FROM public.product_fit_assignment_events
        WHERE product_id = p_product_id
        ORDER BY created_at DESC
        LIMIT 20
      ) e
    ), '[]'::jsonb)
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 10) RPC: guardar equivalencias (atómico por producto)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_save_product_size_labels(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_product_id uuid;
  v_policy text;
  v_labels jsonb;
  v_row jsonb;
  v_count integer := 0;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('edit');

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: payload inválido' USING ERRCODE = '22023';
  END IF;

  v_product_id := NULLIF(p_payload->>'product_id', '')::uuid;
  IF v_product_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product_id) THEN
    RAISE EXCEPTION 'FIT_MODULE_PRODUCT: producto no encontrado' USING ERRCODE = 'P0001';
  END IF;

  v_policy := coalesce(nullif(p_payload->>'numbering_policy', ''), 'keep_original');
  IF v_policy NOT IN ('keep_original', 'commercial_corrected', 'shared_base') THEN
    RAISE EXCEPTION 'FIT_MODULE_POLICY: política inválida' USING ERRCODE = '22023';
  END IF;

  v_labels := coalesce(p_payload->'labels', '[]'::jsonb);
  IF jsonb_typeof(v_labels) <> 'array' OR jsonb_array_length(v_labels) = 0 THEN
    RAISE EXCEPTION 'FIT_MODULE_LABELS: se requiere al menos una equivalencia' USING ERRCODE = '22023';
  END IF;

  -- Validación previa: commercial y factory no vacíos; si corregido, deben poder diferir
  FOR v_row IN SELECT * FROM jsonb_array_elements(v_labels)
  LOOP
    IF nullif(btrim(coalesce(v_row->>'commercial_size', '')), '') IS NULL
       OR nullif(btrim(coalesce(v_row->>'factory_size', '')), '') IS NULL THEN
      RAISE EXCEPTION 'FIT_MODULE_LABELS: commercial_size y factory_size son obligatorios'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  DELETE FROM public.product_size_labels WHERE product_id = v_product_id;

  FOR v_row IN SELECT * FROM jsonb_array_elements(v_labels)
  LOOP
    INSERT INTO public.product_size_labels (
      product_id, commercial_size, factory_size, numbering_policy, created_by, updated_at
    ) VALUES (
      v_product_id,
      btrim(v_row->>'commercial_size'),
      btrim(v_row->>'factory_size'),
      coalesce(nullif(v_row->>'numbering_policy', ''), v_policy),
      v_uid,
      now()
    );
    v_count := v_count + 1;
  END LOOP;

  INSERT INTO public.product_fit_assignment_events (product_id, assignment_id, event_type, payload, actor_id)
  VALUES (
    v_product_id,
    (SELECT id FROM public.product_fit_assignments WHERE product_id = v_product_id),
    'labels_saved',
    jsonb_build_object('count', v_count, 'numbering_policy', v_policy),
    v_uid
  );

  RETURN jsonb_build_object('product_id', v_product_id, 'labels_count', v_count);
END;
$$;

-- ---------------------------------------------------------------------------
-- 11) Core asignación (1 producto)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_fit_assign_one_product(
  p_product_id uuid,
  p_payload jsonb,
  p_allow_overwrite boolean,
  p_actor uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_prod public.products%ROWTYPE;
  v_family public.size_families%ROWTYPE;
  v_config public.fit_reusable_configs%ROWTYPE;
  v_analysis public.size_analyses%ROWTYPE;
  v_existing public.product_fit_assignments%ROWTYPE;
  v_profile text;
  v_policy text;
  v_shift smallint;
  v_ref_status text;
  v_source text;
  v_reason text;
  v_analysis_id uuid;
  v_config_id uuid;
  v_assignment_id uuid;
  v_event text;
  v_warnings jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_prod FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'incompatible', 'product_id', p_product_id, 'reason', 'producto_no_encontrado');
  END IF;

  SELECT * INTO v_existing FROM public.product_fit_assignments WHERE product_id = p_product_id;
  IF v_existing.id IS NOT NULL AND NOT coalesce(p_allow_overwrite, false) THEN
    RETURN jsonb_build_object(
      'status', 'skipped',
      'product_id', p_product_id,
      'reason', 'ya_tiene_asignacion',
      'existing_profile', v_existing.profile_code,
      'existing_policy', v_existing.numbering_policy
    );
  END IF;

  IF v_existing.id IS NOT NULL AND coalesce(p_allow_overwrite, false)
     AND nullif(btrim(coalesce(p_payload->>'reason', '')), '') IS NULL THEN
    RETURN jsonb_build_object(
      'status', 'incompatible',
      'product_id', p_product_id,
      'reason', 'reasignacion_requiere_motivo'
    );
  END IF;

  v_config_id := NULLIF(p_payload->>'reusable_config_id', '')::uuid;
  IF v_config_id IS NOT NULL THEN
    SELECT * INTO v_config FROM public.fit_reusable_configs
     WHERE id = v_config_id AND status = 'active';
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'incompatible', 'product_id', p_product_id, 'reason', 'config_invalida');
    END IF;
  END IF;

  v_analysis_id := NULLIF(p_payload->>'analysis_id', '')::uuid;
  IF v_analysis_id IS NOT NULL THEN
    SELECT * INTO v_analysis FROM public.size_analyses WHERE id = v_analysis_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'incompatible', 'product_id', p_product_id, 'reason', 'analisis_inexistente');
    END IF;
  END IF;

  -- Familia: payload > config > analysis
  IF nullif(p_payload->>'family_code', '') IS NOT NULL THEN
    SELECT * INTO v_family FROM public.size_families
     WHERE code = lower(btrim(p_payload->>'family_code'));
  ELSIF v_config.id IS NOT NULL THEN
    SELECT * INTO v_family FROM public.size_families WHERE id = v_config.family_id;
  ELSIF v_analysis.id IS NOT NULL THEN
    SELECT * INTO v_family FROM public.size_families WHERE id = v_analysis.family_id;
  END IF;

  IF v_family.id IS NULL THEN
    RETURN jsonb_build_object('status', 'incompatible', 'product_id', p_product_id, 'reason', 'familia_requerida');
  END IF;

  IF NOT v_family.analyzer_enabled AND coalesce(p_payload->>'force_apparel', 'false') <> 'true' THEN
    v_warnings := v_warnings || jsonb_build_array('familia_sin_analizador');
  END IF;

  v_profile := coalesce(
    nullif(p_payload->>'profile_code', ''),
    v_config.profile_code,
    v_analysis.decision_profile_code,
    v_analysis.auto_profile_code
  );
  IF v_profile IS NULL OR v_profile NOT IN ('A', 'B', 'C', 'D') THEN
    RETURN jsonb_build_object('status', 'incompatible', 'product_id', p_product_id, 'reason', 'perfil_requerido');
  END IF;

  v_policy := coalesce(
    nullif(p_payload->>'numbering_policy', ''),
    v_config.numbering_policy,
    CASE
      WHEN v_analysis.base_type = 'compartida' THEN 'shared_base'
      WHEN v_profile IN ('A', 'B') THEN 'commercial_corrected'
      ELSE 'keep_original'
    END
  );

  -- Reglas de negocio: D y bases compartidas no corrigen por defecto
  IF v_policy = 'commercial_corrected' AND v_profile = 'D' THEN
    v_policy := 'keep_original';
    v_warnings := v_warnings || jsonb_build_array('perfil_d_mantiene_original');
  END IF;
  IF coalesce(p_payload->>'base_type', v_analysis.base_type, v_config.base_type, 'individual') = 'compartida'
     AND coalesce(p_payload->>'force_correct_shared', 'false') <> 'true' THEN
    v_policy := 'shared_base';
    v_warnings := v_warnings || jsonb_build_array('base_compartida_sin_correccion_auto');
  END IF;

  v_shift := coalesce(
    CASE WHEN p_payload ? 'suggested_shift' THEN (p_payload->>'suggested_shift')::smallint ELSE NULL END,
    v_config.suggested_shift,
    v_analysis.decision_shift,
    v_analysis.auto_suggested_shift,
    CASE v_profile WHEN 'A' THEN -2 WHEN 'B' THEN -1 ELSE 0 END
  );

  IF v_policy IN ('keep_original', 'shared_base') THEN
    v_shift := 0;
  END IF;

  v_ref_status := coalesce(
    nullif(p_payload->>'reference_status', ''),
    v_config.reference_status,
    v_analysis.reference_status,
    'provisional'
  );

  IF v_ref_status = 'sin_referencia' AND v_policy = 'commercial_corrected'
     AND coalesce(p_payload->>'force_without_refs', 'false') <> 'true' THEN
    RETURN jsonb_build_object(
      'status', 'incompatible',
      'product_id', p_product_id,
      'reason', 'sin_referencias_no_corrige',
      'warnings', v_warnings
    );
  END IF;

  -- Advertencia ML: no se toca size_chart_id; solo informa
  IF v_prod.size_chart_id IS NOT NULL AND v_policy = 'commercial_corrected' THEN
    v_warnings := v_warnings || jsonb_build_array('tiene_tabla_ml_separada');
  END IF;

  v_source := coalesce(
    nullif(p_payload->>'source', ''),
    CASE
      WHEN v_analysis_id IS NOT NULL THEN 'analysis'
      WHEN v_config_id IS NOT NULL THEN 'reusable_config'
      ELSE 'direct_profile'
    END
  );
  v_reason := nullif(btrim(coalesce(p_payload->>'reason', '')), '');

  IF v_existing.id IS NOT NULL THEN
    UPDATE public.product_fit_assignments SET
      family_id = v_family.id,
      profile_code = v_profile,
      reusable_config_id = v_config_id,
      analysis_id = v_analysis_id,
      numbering_policy = v_policy,
      suggested_shift = v_shift,
      reference_status = v_ref_status,
      source = v_source,
      reason = v_reason,
      assigned_by = p_actor,
      assigned_at = now(),
      updated_at = now()
    WHERE product_id = p_product_id
    RETURNING id INTO v_assignment_id;
    v_event := 'reassigned';
  ELSE
    INSERT INTO public.product_fit_assignments (
      product_id, family_id, profile_code, reusable_config_id, analysis_id,
      numbering_policy, suggested_shift, reference_status, source, reason,
      assigned_by, assigned_at, updated_at
    ) VALUES (
      p_product_id, v_family.id, v_profile, v_config_id, v_analysis_id,
      v_policy, v_shift, v_ref_status, v_source, v_reason,
      p_actor, now(), now()
    )
    RETURNING id INTO v_assignment_id;
    v_event := 'assigned';
  END IF;

  INSERT INTO public.product_fit_assignment_events (
    product_id, assignment_id, event_type, payload, actor_id
  ) VALUES (
    p_product_id,
    v_assignment_id,
    v_event,
    jsonb_build_object(
      'profile_code', v_profile,
      'numbering_policy', v_policy,
      'suggested_shift', v_shift,
      'source', v_source,
      'analysis_id', v_analysis_id,
      'reusable_config_id', v_config_id,
      'reason', v_reason,
      'warnings', v_warnings,
      'size_chart_id_untouched', v_prod.size_chart_id
    ),
    p_actor
  );

  RETURN jsonb_build_object(
    'status', 'ok',
    'product_id', p_product_id,
    'assignment_id', v_assignment_id,
    'profile_code', v_profile,
    'numbering_policy', v_policy,
    'suggested_shift', v_shift,
    'reference_status', v_ref_status,
    'warnings', v_warnings,
    'event', v_event
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_fit_assign_one_product(uuid, jsonb, boolean, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 12) RPC: asignar (1..N) con overwrite explícito
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_assign_product_fit(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ids uuid[];
  v_id uuid;
  v_allow boolean;
  v_results jsonb := '[]'::jsonb;
  v_one jsonb;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('edit');
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: payload inválido' USING ERRCODE = '22023';
  END IF;

  IF p_payload ? 'product_ids' AND jsonb_typeof(p_payload->'product_ids') = 'array' THEN
    SELECT array_agg(x::uuid) INTO v_ids
    FROM jsonb_array_elements_text(p_payload->'product_ids') AS t(x);
  ELSIF nullif(p_payload->>'product_id', '') IS NOT NULL THEN
    v_ids := ARRAY[(p_payload->>'product_id')::uuid];
  ELSE
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: product_id(s) requerido' USING ERRCODE = '22023';
  END IF;

  IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: sin productos' USING ERRCODE = '22023';
  END IF;

  v_allow := coalesce((p_payload->>'allow_overwrite')::boolean, false);

  FOREACH v_id IN ARRAY v_ids
  LOOP
    v_one := public.fn_fit_assign_one_product(v_id, p_payload, v_allow, v_uid);
    v_results := v_results || jsonb_build_array(v_one);
  END LOOP;

  RETURN jsonb_build_object(
    'results', v_results,
    'ok', (SELECT count(*) FROM jsonb_array_elements(v_results) r WHERE r->>'status' = 'ok'),
    'skipped', (SELECT count(*) FROM jsonb_array_elements(v_results) r WHERE r->>'status' = 'skipped'),
    'incompatible', (SELECT count(*) FROM jsonb_array_elements(v_results) r WHERE r->>'status' = 'incompatible')
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 13) RPC: preview / bulk
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_preview_bulk_fit_assign(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ids uuid[];
  v_id uuid;
  v_items jsonb := '[]'::jsonb;
  v_prod public.products%ROWTYPE;
  v_existing public.product_fit_assignments%ROWTYPE;
  v_status text;
  v_reason text;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');
  IF p_payload IS NULL OR jsonb_typeof(p_payload->'product_ids') <> 'array' THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: product_ids requerido' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(x::uuid) INTO v_ids
  FROM jsonb_array_elements_text(p_payload->'product_ids') AS t(x);

  IF v_ids IS NULL THEN
    RETURN jsonb_build_object('items', '[]'::jsonb);
  END IF;

  FOREACH v_id IN ARRAY v_ids
  LOOP
    SELECT * INTO v_prod FROM public.products WHERE id = v_id;
    IF NOT FOUND THEN
      v_status := 'incompatible';
      v_reason := 'producto_no_encontrado';
    ELSE
      SELECT * INTO v_existing FROM public.product_fit_assignments WHERE product_id = v_id;
      IF FOUND THEN
        v_status := 'would_overwrite';
        v_reason := 'ya_tiene_asignacion';
      ELSE
        v_status := 'would_assign';
        v_reason := NULL;
      END IF;
    END IF;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'product_id', v_id,
      'name', v_prod.name,
      'handle', v_prod.handle,
      'size_chart_id', v_prod.size_chart_id,
      'status', v_status,
      'reason', v_reason,
      'existing_profile', v_existing.profile_code,
      'existing_policy', v_existing.numbering_policy
    ));
    v_existing := NULL;
  END LOOP;

  RETURN jsonb_build_object('items', v_items);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_bulk_assign_product_fit(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Misma semántica que assign; require reason si allow_overwrite
  RETURN public.rpc_admin_assign_product_fit(p_payload);
END;
$$;

-- ---------------------------------------------------------------------------
-- 14) RPC: equivalencias para etiquetas / prep (batch)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_get_size_equivalences(p_product_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');
  IF p_product_ids IS NULL OR array_length(p_product_ids, 1) IS NULL THEN
    RETURN '{}'::jsonb;
  END IF;

  RETURN coalesce((
    SELECT jsonb_object_agg(pid::text, labels)
    FROM (
      SELECT
        l.product_id AS pid,
        jsonb_agg(jsonb_build_object(
          'commercial_size', l.commercial_size,
          'factory_size', l.factory_size,
          'numbering_policy', l.numbering_policy,
          'differs', l.commercial_size IS DISTINCT FROM l.factory_size
        ) ORDER BY l.commercial_size) AS labels
      FROM public.product_size_labels l
      WHERE l.product_id = ANY (p_product_ids)
      GROUP BY l.product_id
    ) q
  ), '{}'::jsonb);
END;
$$;

-- ---------------------------------------------------------------------------
-- 15) RPC: configs reutilizables CRUD mínimo + list
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_list_fit_reusable_configs()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', c.id,
      'code', c.code,
      'name', c.name,
      'family_id', c.family_id,
      'family_code', f.code,
      'profile_code', c.profile_code,
      'numbering_policy', c.numbering_policy,
      'suggested_shift', c.suggested_shift,
      'shoe_type', c.shoe_type,
      'base_type', c.base_type,
      'reference_status', c.reference_status,
      'notes', c.notes,
      'status', c.status,
      'version', c.version
    ) ORDER BY f.sort_order, c.name)
    FROM public.fit_reusable_configs c
    JOIN public.size_families f ON f.id = c.family_id
    WHERE c.status <> 'retired'
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_save_fit_reusable_config(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_family public.size_families%ROWTYPE;
  v_id uuid;
  v_code text;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('edit');
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_family FROM public.size_families
   WHERE code = lower(btrim(coalesce(p_payload->>'family_code', '')));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIT_MODULE_FAMILY: familia desconocida' USING ERRCODE = 'P0001';
  END IF;

  v_code := lower(btrim(coalesce(p_payload->>'code', '')));
  IF v_code = '' THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: code requerido' USING ERRCODE = '22023';
  END IF;

  v_id := NULLIF(p_payload->>'id', '')::uuid;
  IF v_id IS NULL THEN
    INSERT INTO public.fit_reusable_configs (
      code, name, family_id, profile_code, numbering_policy, suggested_shift,
      shoe_type, base_type, reference_status, notes, status, created_by, updated_at
    ) VALUES (
      v_code,
      btrim(p_payload->>'name'),
      v_family.id,
      upper(btrim(p_payload->>'profile_code')),
      coalesce(nullif(p_payload->>'numbering_policy', ''), 'keep_original'),
      coalesce((p_payload->>'suggested_shift')::smallint, 0),
      nullif(p_payload->>'shoe_type', ''),
      coalesce(nullif(p_payload->>'base_type', ''), 'individual'),
      coalesce(nullif(p_payload->>'reference_status', ''), 'provisional'),
      nullif(btrim(coalesce(p_payload->>'notes', '')), ''),
      'active',
      v_uid,
      now()
    )
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.fit_reusable_configs SET
      name = btrim(p_payload->>'name'),
      family_id = v_family.id,
      profile_code = upper(btrim(p_payload->>'profile_code')),
      numbering_policy = coalesce(nullif(p_payload->>'numbering_policy', ''), numbering_policy),
      suggested_shift = coalesce((p_payload->>'suggested_shift')::smallint, suggested_shift),
      shoe_type = nullif(p_payload->>'shoe_type', ''),
      base_type = coalesce(nullif(p_payload->>'base_type', ''), base_type),
      reference_status = coalesce(nullif(p_payload->>'reference_status', ''), reference_status),
      notes = nullif(btrim(coalesce(p_payload->>'notes', '')), ''),
      updated_at = now()
    WHERE id = v_id
    RETURNING id INTO v_id;
  END IF;

  RETURN jsonb_build_object('id', v_id, 'code', v_code);
END;
$$;

-- ---------------------------------------------------------------------------
-- 16) Preflight ML (solo lectura / bloqueo de operación ML; no escribe)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_fit_ml_preflight(p_product_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_prod public.products%ROWTYPE;
  v_asg public.product_fit_assignments%ROWTYPE;
  v_blockers jsonb := '[]'::jsonb;
  v_warnings jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');
  SELECT * INTO v_prod FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIT_MODULE_PRODUCT: producto no encontrado' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_asg FROM public.product_fit_assignments WHERE product_id = p_product_id;

  IF v_asg.id IS NOT NULL AND v_asg.numbering_policy = 'commercial_corrected' THEN
    v_warnings := v_warnings || jsonb_build_array(
      'numeracion_ya_corregida_comercial: el motor ML no debe volver a desplazar talles'
    );

    -- Labels incompletos → no habilitar ML
    IF EXISTS (
      SELECT 1
      FROM public.product_variants pv
      JOIN public.variant_sizes vs ON vs.variant_id = pv.id
      LEFT JOIN public.product_size_labels l
        ON l.product_id = pv.product_id
       AND l.commercial_size = vs.size
      WHERE pv.product_id = p_product_id
        AND l.id IS NULL
    ) THEN
      v_blockers := v_blockers || jsonb_build_array(
        'equivalencias_incompletas: no se puede habilitar ML con numeración corregida sin product_size_labels'
      );
    END IF;

    -- Tabla ML con etiquetas distintas a la numeración comercial → bloqueo
    IF v_prod.size_chart_id IS NOT NULL THEN
      IF EXISTS (
        SELECT 1
        FROM (
          SELECT DISTINCT vs.size AS label
          FROM public.product_variants pv
          JOIN public.variant_sizes vs ON vs.variant_id = pv.id
          WHERE pv.product_id = p_product_id
        ) c
        FULL OUTER JOIN (
          SELECT DISTINCT r.size_label AS label
          FROM public.size_chart_rows r
          WHERE r.size_chart_id = v_prod.size_chart_id
            AND r.measure_cm IS NOT NULL
        ) m ON m.label = c.label
        WHERE c.label IS NULL OR m.label IS NULL
      ) THEN
        v_blockers := v_blockers || jsonb_build_array(
          'tabla_ml_incompatible: las etiquetas de size_charts no coinciden con la numeración comercial FYL'
        );
      END IF;
    END IF;
  END IF;

  IF v_asg.id IS NOT NULL AND v_asg.reference_status = 'provisional' THEN
    v_warnings := v_warnings || jsonb_build_array(
      'referencia_provisional: no valida automáticamente una guía de pie pública'
    );
  END IF;

  IF v_asg.id IS NOT NULL AND v_asg.reference_status = 'sin_referencia' THEN
    v_blockers := v_blockers || jsonb_build_array(
      'sin_referencia_calibrada: no preparar guía ML ni corrección adicional'
    );
  END IF;

  -- La asignación FYL NUNCA implica cambiar size_chart_id
  v_warnings := v_warnings || jsonb_build_array(
    'asignacion_fyl_no_modifica_size_chart_id'
  );

  IF v_prod.size_chart_id IS NULL THEN
    v_warnings := v_warnings || jsonb_build_array('sin_tabla_ml_asignada');
  END IF;

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'size_chart_id', v_prod.size_chart_id,
    'fit_assignment', CASE WHEN v_asg.id IS NULL THEN NULL ELSE to_jsonb(v_asg) END,
    'blockers', v_blockers,
    'warnings', v_warnings,
    'can_prepare_ml', jsonb_array_length(v_blockers) = 0,
    'can_enable_meli', jsonb_array_length(v_blockers) = 0
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 17) Preview curva comercial (puro; no escribe)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_preview_commercial_curve(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_factory jsonb;
  v_shift integer;
  v_policy text;
  v_profile text;
  v_out jsonb := '[]'::jsonb;
  v_label text;
  v_commercial text;
  v_confirmed boolean;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');
  v_factory := coalesce(p_payload->'factory_sizes', '[]'::jsonb);
  v_profile := upper(coalesce(p_payload->>'profile_code', 'C'));
  v_policy := coalesce(p_payload->>'numbering_policy', 'keep_original');
  v_shift := coalesce((p_payload->>'suggested_shift')::integer,
    CASE v_profile WHEN 'A' THEN -2 WHEN 'B' THEN -1 ELSE 0 END);
  v_confirmed := coalesce((p_payload->>'confirm_correction')::boolean, false);

  IF v_profile = 'D' OR v_policy IN ('keep_original', 'shared_base') THEN
    v_shift := 0;
  END IF;

  IF v_policy = 'commercial_corrected' AND NOT v_confirmed THEN
    -- Preview only: still compute suggested, mark unconfirmed
    NULL;
  END IF;

  FOR v_label IN SELECT jsonb_array_elements_text(v_factory)
  LOOP
    v_commercial := CASE
      WHEN v_policy = 'commercial_corrected' THEN public.fn_fit_shift_size_label(v_label, v_shift)
      ELSE v_label
    END;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'factory_size', v_label,
      'commercial_size', coalesce(v_commercial, v_label),
      'shift_applied', CASE WHEN v_policy = 'commercial_corrected' THEN v_shift ELSE 0 END
    ));
  END LOOP;

  RETURN jsonb_build_object(
    'profile_code', v_profile,
    'numbering_policy', v_policy,
    'suggested_shift', v_shift,
    'correction_confirmed', v_confirmed,
    'rows', v_out,
    'ready_to_persist', (v_policy <> 'commercial_corrected') OR v_confirmed
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 18) Bundle atómico: labels + assignment + validación de cobertura
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_save_product_fit_bundle(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_product_id uuid;
  v_policy text;
  v_labels jsonb;
  v_assign jsonb;
  v_labels_result jsonb;
  v_assign_result jsonb;
  v_missing text[];
  v_require_complete boolean;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('edit');

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: payload inválido' USING ERRCODE = '22023';
  END IF;

  v_product_id := NULLIF(p_payload->>'product_id', '')::uuid;
  IF v_product_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product_id) THEN
    RAISE EXCEPTION 'FIT_MODULE_PRODUCT: producto no encontrado' USING ERRCODE = 'P0001';
  END IF;

  v_policy := coalesce(nullif(p_payload->>'numbering_policy', ''), 'keep_original');
  v_require_complete := coalesce((p_payload->>'require_complete')::boolean, v_policy = 'commercial_corrected');
  v_labels := coalesce(p_payload->'labels', '[]'::jsonb);
  v_assign := coalesce(p_payload->'assignment', '{}'::jsonb);
  v_assign := v_assign || jsonb_build_object(
    'product_id', v_product_id,
    'numbering_policy', coalesce(nullif(v_assign->>'numbering_policy', ''), v_policy)
  );

  -- 1) Labels (misma transacción de la función)
  IF jsonb_typeof(v_labels) = 'array' AND jsonb_array_length(v_labels) > 0 THEN
    v_labels_result := public.rpc_admin_save_product_size_labels(jsonb_build_object(
      'product_id', v_product_id,
      'numbering_policy', v_policy,
      'labels', v_labels
    ));
  ELSIF v_require_complete THEN
    RAISE EXCEPTION 'FIT_MODULE_LABELS: commercial_corrected exige equivalencias en el mismo guardado'
      USING ERRCODE = '22023';
  END IF;

  -- 2) Asignación opcional
  IF v_assign ? 'profile_code' OR v_assign ? 'reusable_config_id' OR v_assign ? 'analysis_id' THEN
    v_assign := v_assign || jsonb_build_object(
      'allow_overwrite', coalesce((v_assign->>'allow_overwrite')::boolean, true),
      'reason', coalesce(nullif(v_assign->>'reason', ''), 'Bundle atómico ficha producto')
    );
    v_assign_result := public.rpc_admin_assign_product_fit(v_assign);
  END IF;

  -- 3) Cobertura: todo talle comercial debe tener fábrica si require_complete
  IF v_require_complete THEN
    SELECT array_agg(DISTINCT vs.size ORDER BY vs.size) INTO v_missing
    FROM public.product_variants pv
    JOIN public.variant_sizes vs ON vs.variant_id = pv.id
    LEFT JOIN public.product_size_labels l
      ON l.product_id = pv.product_id
     AND l.commercial_size = vs.size
    WHERE pv.product_id = v_product_id
      AND l.id IS NULL;

    IF v_missing IS NOT NULL THEN
      RAISE EXCEPTION 'FIT_MODULE_INCOMPLETE: faltan equivalencias para talles comerciales: %',
        array_to_string(v_missing, ', ')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Evento de bundle
  INSERT INTO public.product_fit_assignment_events (product_id, assignment_id, event_type, payload, actor_id)
  VALUES (
    v_product_id,
    (SELECT id FROM public.product_fit_assignments WHERE product_id = v_product_id),
    'labels_saved',
    jsonb_build_object(
      'bundle', true,
      'numbering_policy', v_policy,
      'labels', v_labels_result,
      'assignment', v_assign_result
    ),
    v_uid
  );

  RETURN jsonb_build_object(
    'product_id', v_product_id,
    'labels', v_labels_result,
    'assignment', v_assign_result,
    'complete', true
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_clear_product_fit(p_product_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_asg public.product_fit_assignments%ROWTYPE;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('edit');
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: product_id requerido' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_asg FROM public.product_fit_assignments WHERE product_id = p_product_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('cleared', false, 'reason', 'sin_asignacion');
  END IF;

  -- Evento ANTES del DELETE: assignment_id tiene FK a product_fit_assignments.
  INSERT INTO public.product_fit_assignment_events (product_id, assignment_id, event_type, payload, actor_id)
  VALUES (
    p_product_id,
    v_asg.id,
    'cleared',
    jsonb_build_object(
      'previous', to_jsonb(v_asg),
      'reason', nullif(btrim(coalesce(p_reason, '')), ''),
      'labels_preserved', true
    ),
    v_uid
  );

  DELETE FROM public.product_fit_assignments WHERE product_id = p_product_id;

  -- IMPORTANTE: no borra product_size_labels
  RETURN jsonb_build_object('cleared', true, 'labels_preserved', true);
END;
$$;

-- ---------------------------------------------------------------------------
-- 19) GRANTs RPC
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rpc_admin_search_products_for_fit(text, integer) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_get_product_fit(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_save_product_size_labels(jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_assign_product_fit(jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_preview_bulk_fit_assign(jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_bulk_assign_product_fit(jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_get_size_equivalences(uuid[]) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_list_fit_reusable_configs() FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_save_fit_reusable_config(jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_fit_ml_preflight(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_preview_commercial_curve(jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_save_product_fit_bundle(jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_clear_product_fit(uuid, text) FROM PUBLIC, anon, service_role;

GRANT EXECUTE ON FUNCTION public.rpc_admin_search_products_for_fit(text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_get_product_fit(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_save_product_size_labels(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_assign_product_fit(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_preview_bulk_fit_assign(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_bulk_assign_product_fit(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_get_size_equivalences(uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_list_fit_reusable_configs() TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_save_fit_reusable_config(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_fit_ml_preflight(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_preview_commercial_curve(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_save_product_fit_bundle(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_clear_product_fit(uuid, text) TO authenticated;

-- Semilla: configs genéricas A/B/C/D femenino (provisional)
INSERT INTO public.fit_reusable_configs (
  code, name, family_id, profile_code, numbering_policy, suggested_shift,
  shoe_type, base_type, reference_status, notes, status
)
SELECT
  v.code, v.name, f.id, v.profile, v.policy, v.shift,
  'cerrado', 'individual', 'provisional', v.notes, 'active'
FROM public.size_families f
CROSS JOIN (VALUES
  ('fem-perfil-a', 'Femenino perfil A (muy chico, −2)', 'A', 'commercial_corrected', -2,
   'Provisional. Corrección comercial solo con confirmación en producto nuevo.'),
  ('fem-perfil-b', 'Femenino perfil B (chico, −1)', 'B', 'commercial_corrected', -1,
   'Provisional.'),
  ('fem-perfil-c', 'Femenino perfil C (normal)', 'C', 'keep_original', 0,
   'Provisional. Mantiene numeración de fábrica.'),
  ('fem-perfil-d', 'Femenino perfil D (grande)', 'D', 'keep_original', 0,
   'Provisional. Perfil D no corrige numeración.')
) AS v(code, name, profile, policy, shift, notes)
WHERE f.code = 'femenino'
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 19) Bloqueo ML backend (además del checkbox/preflight UI)
--     Extiende fn_product_meli_missing_for + guard de meli_enabled.
--     Un producto commercial_corrected incompleto no puede habilitarse ML.
--     No genera publicaciones. No toca size_chart_id.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_fit_meli_blockers_for_product(p_product_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_asg public.product_fit_assignments%ROWTYPE;
  v_blockers text[] := ARRAY[]::text[];
BEGIN
  IF p_product_id IS NULL THEN
    RETURN v_blockers;
  END IF;

  SELECT * INTO v_asg
  FROM public.product_fit_assignments
  WHERE product_id = p_product_id;

  IF NOT FOUND THEN
    RETURN v_blockers;
  END IF;

  IF v_asg.numbering_policy = 'commercial_corrected' THEN
    IF EXISTS (
      SELECT 1
      FROM public.product_variants pv
      JOIN public.variant_sizes vs ON vs.variant_id = pv.id
      LEFT JOIN public.product_size_labels l
        ON l.product_id = pv.product_id
       AND l.commercial_size = vs.size
      WHERE pv.product_id = p_product_id
        AND l.id IS NULL
    ) THEN
      v_blockers := array_append(v_blockers, 'equivalencias_fit_incompletas');
    END IF;

    -- Segunda corrección / guía ML incompatible con numeración comercial
    IF EXISTS (
      SELECT 1
      FROM public.products p
      WHERE p.id = p_product_id
        AND p.size_chart_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM (
            SELECT DISTINCT vs.size AS label
            FROM public.product_variants pv
            JOIN public.variant_sizes vs ON vs.variant_id = pv.id
            WHERE pv.product_id = p_product_id
          ) c
          FULL OUTER JOIN (
            SELECT DISTINCT r.size_label AS label
            FROM public.size_chart_rows r
            WHERE r.size_chart_id = (
              SELECT size_chart_id FROM public.products WHERE id = p_product_id
            )
              AND r.measure_cm IS NOT NULL
          ) m ON m.label = c.label
          WHERE c.label IS NULL OR m.label IS NULL
        )
    ) THEN
      v_blockers := array_append(v_blockers, 'tabla_ml_incompatible_con_fit');
    END IF;
  END IF;

  IF v_asg.reference_status = 'sin_referencia' THEN
    v_blockers := array_append(v_blockers, 'sin_referencia_calibrada_fit');
  END IF;

  RETURN v_blockers;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_product_meli_missing_for(p public.products)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_missing  text[] := ARRAY[]::text[];
  v_chart_ok boolean := false;
  v_fit      text[];
BEGIN
  IF p.category IS DISTINCT FROM 'Calzado' THEN
    RETURN ARRAY['categoria_no_soportada'];
  END IF;

  IF p.size_chart_id IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM public.size_charts c
                    WHERE c.id = p.size_chart_id AND c.archived_at IS NULL)
       AND EXISTS (SELECT 1 FROM public.size_chart_rows r
                    WHERE r.size_chart_id = p.size_chart_id)
       AND NOT EXISTS (SELECT 1 FROM public.size_chart_rows r
                        WHERE r.size_chart_id = p.size_chart_id AND r.measure_cm IS NULL)
      INTO v_chart_ok;
  END IF;
  IF NOT v_chart_ok THEN
    v_missing := array_append(v_missing, 'tabla_de_talles'::text);
  END IF;

  IF p.weight_kg IS NULL OR p.weight_kg <= 0 THEN
    v_missing := array_append(v_missing, 'peso'::text);
  END IF;

  IF p.width_cm  IS NULL OR p.width_cm  <= 0
  OR p.height_cm IS NULL OR p.height_cm <= 0
  OR p.length_cm IS NULL OR p.length_cm <= 0 THEN
    v_missing := array_append(v_missing, 'medidas_paquete'::text);
  END IF;

  IF p.capellada_material_id IS NULL THEN
    v_missing := array_append(v_missing, 'material_capellada'::text);
  END IF;
  IF p.base_material_id IS NULL THEN
    v_missing := array_append(v_missing, 'material_base'::text);
  END IF;
  IF p.base_altura_id IS NULL THEN
    v_missing := array_append(v_missing, 'altura_base'::text);
  END IF;

  -- Bloqueos FYL (422): efectivos en backend, no solo checkbox admin
  IF to_regclass('public.product_fit_assignments') IS NOT NULL THEN
    v_fit := public.fn_fit_meli_blockers_for_product(p.id);
    IF coalesce(array_length(v_fit, 1), 0) > 0 THEN
      v_missing := v_missing || v_fit;
    END IF;
  END IF;

  RETURN v_missing;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.fn_products_meli_enabled_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_missing text[];
BEGIN
  IF NOT NEW.meli_enabled THEN
    RETURN NEW;
  END IF;

  v_missing := public.fn_product_meli_missing_for(NEW);
  IF coalesce(array_length(v_missing, 1), 0) > 0 THEN
    RAISE EXCEPTION 'MELI_REQUIREMENTS_MISSING: %', array_to_string(v_missing, ',')
      USING ERRCODE = 'P0001',
            HINT = 'No se puede habilitar en Mercado Libre: faltan requisitos (incluye bloqueos FYL).';
  END IF;

  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION public.fn_fit_meli_blockers_for_product(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_fit_meli_blockers_for_product(uuid) TO service_role;

COMMIT;
