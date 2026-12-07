-- 421_fit_module_talles_calces.sql
--
-- Fase 2 — Módulo interno de talles y calces FYL (aditivo).
-- Independiente de Mercado Libre / size_charts / foot_size_standard / meli_*.
-- No toca products.size_chart_id, variant_sizes, stock, SKU, QR, carritos ni pedidos.
-- No crea guías públicas ni asignaciones a productos (Fase 4).
--
-- Numeración: siguiente libre tras 420 (guide identity ML). Verificar prod antes de aplicar.
-- Rollback: 421_ROLLBACK_fit_module_talles_calces.sql
--
-- Seguridad: RLS on sin policies abiertas; GRANT mínimo service_role;
-- RPC SECURITY DEFINER con has_permission(products, view|edit).

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1) Familias
-- ---------------------------------------------------------------------------

CREATE TABLE public.size_families (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text NOT NULL,
  name              text NOT NULL,
  analyzer_enabled  boolean NOT NULL DEFAULT true,
  sort_order        smallint NOT NULL DEFAULT 100,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT size_families_code_check
    CHECK (code = lower(btrim(code)) AND char_length(code) BETWEEN 2 AND 40),
  CONSTRAINT size_families_name_check
    CHECK (char_length(name) BETWEEN 1 AND 80 AND name = btrim(name)),
  CONSTRAINT size_families_code_unique UNIQUE (code)
);

COMMENT ON TABLE public.size_families IS
  'canonical:421 Familias de talles FYL (calzado + apparel fuera del analizador).';

-- ---------------------------------------------------------------------------
-- 2) Métodos de medición
-- ---------------------------------------------------------------------------

CREATE TABLE public.size_measurement_methods (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL,
  name           text NOT NULL,
  instructions   text,
  status         text NOT NULL DEFAULT 'provisional',
  sort_order     smallint NOT NULL DEFAULT 100,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT size_measurement_methods_code_check
    CHECK (code = lower(btrim(code)) AND char_length(code) BETWEEN 2 AND 60),
  CONSTRAINT size_measurement_methods_name_check
    CHECK (char_length(name) BETWEEN 1 AND 80 AND name = btrim(name)),
  CONSTRAINT size_measurement_methods_status_check
    CHECK (status IN ('provisional', 'calibrated', 'retired')),
  CONSTRAINT size_measurement_methods_instructions_check
    CHECK (instructions IS NULL OR char_length(instructions) <= 2000),
  CONSTRAINT size_measurement_methods_code_unique UNIQUE (code)
);

COMMENT ON TABLE public.size_measurement_methods IS
  'canonical:421 Métodos de medición del módulo FYL (no son holguras ML).';

-- ---------------------------------------------------------------------------
-- 3) Sets y filas de referencia (shoe | foot)
-- ---------------------------------------------------------------------------

CREATE TABLE public.size_reference_sets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id      uuid NOT NULL REFERENCES public.size_families(id) ON DELETE RESTRICT,
  kind           text NOT NULL,
  method_id      uuid REFERENCES public.size_measurement_methods(id) ON DELETE RESTRICT,
  shoe_type      text,
  fit_baseline   text NOT NULL DEFAULT 'normal',
  status         text NOT NULL DEFAULT 'provisional',
  version        integer NOT NULL DEFAULT 1,
  name           text NOT NULL,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  retired_at     timestamptz,
  CONSTRAINT size_reference_sets_kind_check
    CHECK (kind IN ('shoe', 'foot')),
  CONSTRAINT size_reference_sets_shoe_type_check
    CHECK (shoe_type IS NULL OR shoe_type IN ('abierto', 'cerrado')),
  CONSTRAINT size_reference_sets_status_check
    CHECK (status IN ('provisional', 'calibrated', 'retired')),
  CONSTRAINT size_reference_sets_version_check
    CHECK (version >= 1),
  CONSTRAINT size_reference_sets_name_check
    CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
  CONSTRAINT size_reference_sets_notes_check
    CHECK (notes IS NULL OR char_length(notes) <= 1000),
  CONSTRAINT size_reference_sets_shoe_method_check
    CHECK (
      (kind = 'shoe' AND method_id IS NOT NULL AND shoe_type IS NOT NULL)
      OR (kind = 'foot')
    )
);

CREATE UNIQUE INDEX ux_size_reference_sets_active_shoe
  ON public.size_reference_sets (family_id, kind, method_id, shoe_type, version)
  WHERE kind = 'shoe' AND status <> 'retired';

CREATE UNIQUE INDEX ux_size_reference_sets_active_foot
  ON public.size_reference_sets (family_id, kind, version)
  WHERE kind = 'foot' AND status <> 'retired';

COMMENT ON TABLE public.size_reference_sets IS
  'canonical:421 Sets versionados de referencia física (shoe) o largo de pie (foot). Separados de foot_size_standard ML.';

CREATE TABLE public.size_reference_rows (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  set_id       uuid NOT NULL REFERENCES public.size_reference_sets(id) ON DELETE CASCADE,
  position     smallint NOT NULL,
  size_label   text NOT NULL,
  size_key     text GENERATED ALWAYS AS
                 (lower(replace(regexp_replace(size_label, '[[:space:]]+', '', 'g'), ',', '.'))) STORED,
  size_num     numeric(5,2),
  is_double    boolean NOT NULL DEFAULT false,
  measure_cm   numeric(5,2) NOT NULL,
  origin       text NOT NULL,
  CONSTRAINT size_reference_rows_position_check CHECK (position BETWEEN 1 AND 80),
  CONSTRAINT size_reference_rows_label_check
    CHECK (char_length(size_label) BETWEEN 1 AND 12 AND size_label = btrim(size_label)),
  CONSTRAINT size_reference_rows_measure_check
    CHECK (measure_cm >= 5 AND measure_cm <= 40),
  CONSTRAINT size_reference_rows_origin_check
    CHECK (origin IN ('medido', 'extrapolado')),
  CONSTRAINT size_reference_rows_set_key_unique UNIQUE (set_id, size_key),
  CONSTRAINT size_reference_rows_set_position_unique UNIQUE (set_id, position)
);

COMMENT ON TABLE public.size_reference_rows IS
  'canonical:421 Filas de referencia. origin medido|extrapolado. measure_cm = físico del calzado o largo de pie según el set.';

-- ---------------------------------------------------------------------------
-- 4) Reglas / perfiles A–D versionados
-- ---------------------------------------------------------------------------

CREATE TABLE public.fit_rule_sets (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id             uuid REFERENCES public.size_families(id) ON DELETE RESTRICT,
  code                  text NOT NULL,
  name                  text NOT NULL,
  status                text NOT NULL DEFAULT 'draft',
  version               integer NOT NULL DEFAULT 1,
  consistency_tol_cm    numeric(5,2) NOT NULL DEFAULT 0.80,
  progression_cm        numeric(5,2) NOT NULL DEFAULT 0.70,
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  retired_at            timestamptz,
  CONSTRAINT fit_rule_sets_code_check
    CHECK (code = lower(btrim(code)) AND char_length(code) BETWEEN 2 AND 60),
  CONSTRAINT fit_rule_sets_name_check
    CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
  CONSTRAINT fit_rule_sets_status_check
    CHECK (status IN ('draft', 'active', 'retired')),
  CONSTRAINT fit_rule_sets_version_check CHECK (version >= 1),
  CONSTRAINT fit_rule_sets_tol_check CHECK (consistency_tol_cm > 0 AND consistency_tol_cm <= 5),
  CONSTRAINT fit_rule_sets_progression_check CHECK (progression_cm > 0 AND progression_cm <= 5)
);

CREATE UNIQUE INDEX ux_fit_rule_sets_family_code_version
  ON public.fit_rule_sets (coalesce(family_id, '00000000-0000-0000-0000-000000000000'::uuid), code, version);

COMMENT ON TABLE public.fit_rule_sets IS
  'canonical:421 Reglas versionadas de clasificación (bandas en cm). draft|active|retired; active no se edita, se versiona.';

CREATE TABLE public.fit_rule_profiles (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_id       uuid NOT NULL REFERENCES public.fit_rule_sets(id) ON DELETE CASCADE,
  code              text NOT NULL,
  label             text NOT NULL,
  classification    text NOT NULL,
  dev_min_cm        numeric(5,2),
  dev_max_cm        numeric(5,2),
  suggested_shift   smallint NOT NULL DEFAULT 0,
  sort_order        smallint NOT NULL DEFAULT 100,
  CONSTRAINT fit_rule_profiles_code_check CHECK (code IN ('A', 'B', 'C', 'D')),
  CONSTRAINT fit_rule_profiles_classification_check
    CHECK (classification IN ('muy_chico', 'chico', 'normal', 'grande')),
  CONSTRAINT fit_rule_profiles_shift_check CHECK (suggested_shift IN (-2, -1, 0)),
  CONSTRAINT fit_rule_profiles_unique UNIQUE (rule_set_id, code)
);

COMMENT ON TABLE public.fit_rule_profiles IS
  'canonical:421 Perfiles A–D. Clasificación y suggested_shift son conceptos separados; nunca se aplican solos.';

-- ---------------------------------------------------------------------------
-- 5) Análisis, mediciones, eventos (historial)
-- ---------------------------------------------------------------------------

CREATE TABLE public.size_analyses (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id                uuid NOT NULL REFERENCES public.size_families(id) ON DELETE RESTRICT,
  shoe_type                text NOT NULL,
  base_type                text NOT NULL,
  method_id                uuid NOT NULL REFERENCES public.size_measurement_methods(id) ON DELETE RESTRICT,
  manufacturer             text,
  supplier                 text,
  shoe_reference_set_id    uuid REFERENCES public.size_reference_sets(id) ON DELETE SET NULL,
  foot_reference_set_id    uuid REFERENCES public.size_reference_sets(id) ON DELETE SET NULL,
  rule_set_id              uuid REFERENCES public.fit_rule_sets(id) ON DELETE SET NULL,
  reference_status         text NOT NULL DEFAULT 'provisional',
  engine_id                text NOT NULL DEFAULT 'fitAnalyze@v1',
  auto_profile_code        text,
  auto_suggested_shift     smallint,
  auto_aggregate_dev_cm    numeric(5,2),
  auto_warnings            jsonb NOT NULL DEFAULT '[]'::jsonb,
  auto_result              jsonb NOT NULL DEFAULT '{}'::jsonb,
  decision_profile_code    text,
  decision_shift           smallint,
  decision_source          text NOT NULL DEFAULT 'pending',
  decision_notes           text,
  decided_at               timestamptz,
  decided_by               uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT size_analyses_shoe_type_check CHECK (shoe_type IN ('abierto', 'cerrado')),
  CONSTRAINT size_analyses_base_type_check CHECK (base_type IN ('individual', 'compartida')),
  CONSTRAINT size_analyses_reference_status_check
    CHECK (reference_status IN ('provisional', 'calibrated', 'sin_referencia')),
  CONSTRAINT size_analyses_auto_profile_check
    CHECK (auto_profile_code IS NULL OR auto_profile_code IN ('A', 'B', 'C', 'D')),
  CONSTRAINT size_analyses_decision_profile_check
    CHECK (decision_profile_code IS NULL OR decision_profile_code IN ('A', 'B', 'C', 'D')),
  CONSTRAINT size_analyses_decision_source_check
    CHECK (decision_source IN ('pending', 'accepted_auto', 'manual')),
  CONSTRAINT size_analyses_manufacturer_check
    CHECK (manufacturer IS NULL OR char_length(manufacturer) <= 120),
  CONSTRAINT size_analyses_supplier_check
    CHECK (supplier IS NULL OR char_length(supplier) <= 120),
  CONSTRAINT size_analyses_notes_check
    CHECK (decision_notes IS NULL OR char_length(decision_notes) <= 1000)
);

CREATE INDEX ix_size_analyses_created_at ON public.size_analyses (created_at DESC);
CREATE INDEX ix_size_analyses_family ON public.size_analyses (family_id, created_at DESC);

COMMENT ON TABLE public.size_analyses IS
  'canonical:421 Análisis de calce guardados (Fases 2–3). No asigna productos ni escribe size_chart_id.';

CREATE TABLE public.size_analysis_measurements (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id   uuid NOT NULL REFERENCES public.size_analyses(id) ON DELETE CASCADE,
  position      smallint NOT NULL,
  size_label    text NOT NULL,
  size_key      text NOT NULL,
  measure_cm    numeric(5,2) NOT NULL,
  is_double     boolean NOT NULL DEFAULT false,
  ref_cm        numeric(5,2),
  ref_origin    text,
  dev_cm        numeric(5,2),
  row_status    text NOT NULL,
  profile_code  text,
  CONSTRAINT size_analysis_measurements_position_check CHECK (position BETWEEN 1 AND 40),
  CONSTRAINT size_analysis_measurements_label_check
    CHECK (char_length(size_label) BETWEEN 1 AND 12),
  CONSTRAINT size_analysis_measurements_measure_check
    CHECK (measure_cm >= 5 AND measure_cm <= 40),
  CONSTRAINT size_analysis_measurements_origin_check
    CHECK (ref_origin IS NULL OR ref_origin IN ('medido', 'extrapolado')),
  CONSTRAINT size_analysis_measurements_status_check
    CHECK (row_status IN (
      'ok', 'provisional', 'sin_referencia', 'skipped_shared',
      'talle_invalido', 'medida_invalida', 'metodo_incompatible'
    )),
  CONSTRAINT size_analysis_measurements_unique_pos UNIQUE (analysis_id, position)
);

CREATE TABLE public.size_analysis_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id   uuid NOT NULL REFERENCES public.size_analyses(id) ON DELETE CASCADE,
  event_type    text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT size_analysis_events_type_check
    CHECK (event_type IN ('created', 'decided', 'updated', 'note'))
);

CREATE INDEX ix_size_analysis_events_analysis ON public.size_analysis_events (analysis_id, created_at);

-- ---------------------------------------------------------------------------
-- 6) RLS + grants
-- ---------------------------------------------------------------------------

ALTER TABLE public.size_families ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.size_measurement_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.size_reference_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.size_reference_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fit_rule_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fit_rule_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.size_analyses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.size_analysis_measurements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.size_analysis_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.size_families FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.size_measurement_methods FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.size_reference_sets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.size_reference_rows FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.fit_rule_sets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.fit_rule_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.size_analyses FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.size_analysis_measurements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.size_analysis_events FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.size_families TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.size_measurement_methods TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.size_reference_sets TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.size_reference_rows TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.fit_rule_sets TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.fit_rule_profiles TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.size_analyses TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.size_analysis_measurements TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.size_analysis_events TO service_role;

-- ---------------------------------------------------------------------------
-- 7) Semillas provisionales
-- ---------------------------------------------------------------------------

INSERT INTO public.size_families (code, name, analyzer_enabled, sort_order) VALUES
  ('femenino',  'Calzado femenino',  true,  10),
  ('masculino', 'Calzado masculino', true,  20),
  ('infantil',  'Calzado infantil',  true,  30),
  ('bebe',      'Calzado de bebés',  true,  40),
  ('apparel',   'Indumentaria',      false, 90);

INSERT INTO public.size_measurement_methods (code, name, instructions, status, sort_order) VALUES
  (
    'plantilla_interna',
    'Plantilla interna',
    'Sacá la plantilla (si es removible) o medí por dentro del calzado, desde el talón hasta la punta más larga, en cm. Apoyá la regla sobre una superficie plana. No midas el pie del cliente para clasificar el calzado.',
    'provisional',
    10
  ),
  (
    'largo_horma_fisica',
    'Largo físico del calzado (exterior)',
    'Medí el largo externo de la suela/horma de talón a punta, en cm. Usá el mismo método en todas las mediciones del análisis. El método exacto de la referencia experimental femenina aún debe confirmarse.',
    'provisional',
    20
  );

WITH fam AS (
  SELECT id FROM public.size_families WHERE code = 'femenino'
),
meth AS (
  SELECT id FROM public.size_measurement_methods WHERE code = 'plantilla_interna'
),
ins_shoe AS (
  INSERT INTO public.size_reference_sets (
    family_id, kind, method_id, shoe_type, fit_baseline, status, version, name, notes
  )
  SELECT fam.id, 'shoe', meth.id, 'cerrado', 'normal', 'provisional', 1,
         'Femenino cerrado — plantilla v1 (experimental)',
         'Ancla experimental: talle 37 calce normal = 24,0 cm (medido). Resto extrapolado +0,7 cm/talle. No válida para todos los métodos/tipos hasta calibrar.'
    FROM fam, meth
  RETURNING id
),
rows_shoe AS (
  INSERT INTO public.size_reference_rows (set_id, position, size_label, size_num, is_double, measure_cm, origin)
  SELECT s.id, v.ord, v.lbl, v.num, false, v.cm, v.origin
    FROM ins_shoe s
    CROSS JOIN (VALUES
      (1,  '33', 33::numeric, 21.2, 'extrapolado'),
      (2,  '34', 34, 21.9, 'extrapolado'),
      (3,  '35', 35, 22.6, 'extrapolado'),
      (4,  '36', 36, 23.3, 'extrapolado'),
      (5,  '37', 37, 24.0, 'medido'),
      (6,  '38', 38, 24.7, 'extrapolado'),
      (7,  '39', 39, 25.4, 'extrapolado'),
      (8,  '40', 40, 26.1, 'extrapolado'),
      (9,  '41', 41, 26.8, 'extrapolado'),
      (10, '42', 42, 27.5, 'extrapolado'),
      (11, '43', 43, 28.2, 'extrapolado')
    ) AS v(ord, lbl, num, cm, origin)
  RETURNING set_id
),
ins_foot AS (
  INSERT INTO public.size_reference_sets (
    family_id, kind, method_id, shoe_type, fit_baseline, status, version, name, notes
  )
  SELECT fam.id, 'foot', NULL, NULL, 'normal', 'provisional', 1,
         'Femenino pie recomendado v1 (provisional)',
         'Estimación provisional = referencia shoe − 1,0 cm. Solo para guiar trabajo futuro de guías públicas. No publicar.'
    FROM fam
  RETURNING id
)
INSERT INTO public.size_reference_rows (set_id, position, size_label, size_num, is_double, measure_cm, origin)
SELECT f.id, v.ord, v.lbl, v.num, false, v.cm, 'extrapolado'
  FROM ins_foot f
  CROSS JOIN (VALUES
    (1,  '33', 33::numeric, 20.2),
    (2,  '34', 34, 20.9),
    (3,  '35', 35, 21.6),
    (4,  '36', 36, 22.3),
    (5,  '37', 37, 23.0),
    (6,  '38', 38, 23.7),
    (7,  '39', 39, 24.4),
    (8,  '40', 40, 25.1),
    (9,  '41', 41, 25.8),
    (10, '42', 42, 26.5),
    (11, '43', 43, 27.2)
  ) AS v(ord, lbl, num, cm);

-- Misma semilla shoe para abierto (provisional, pendiente calibrar diferencias)
INSERT INTO public.size_reference_sets (
  family_id, kind, method_id, shoe_type, fit_baseline, status, version, name, notes
)
SELECT f.id, 'shoe', m.id, 'abierto', 'normal', 'provisional', 1,
       'Femenino abierto — plantilla v1 (experimental, copia cerrado)',
       'Copia provisional del set cerrado. No asumir igualdad real abierto/cerrado hasta medir.'
  FROM public.size_families f
  JOIN public.size_measurement_methods m ON m.code = 'plantilla_interna'
 WHERE f.code = 'femenino';

INSERT INTO public.size_reference_rows (set_id, position, size_label, size_num, is_double, measure_cm, origin)
SELECT s.id, r.position, r.size_label, r.size_num, false, r.measure_cm, r.origin
  FROM public.size_reference_sets s
  JOIN public.size_reference_sets src
    ON src.family_id = s.family_id
   AND src.kind = 'shoe'
   AND src.shoe_type = 'cerrado'
   AND src.version = 1
  JOIN public.size_reference_rows r ON r.set_id = src.id
 WHERE s.kind = 'shoe' AND s.shoe_type = 'abierto' AND s.version = 1;

INSERT INTO public.fit_rule_sets (
  family_id, code, name, status, version, consistency_tol_cm, progression_cm, notes
)
SELECT f.id, 'default_bands', 'Bandas A–D provisionales (femenino)', 'active', 1, 0.80, 0.70,
       'Bandas iniciales para ensayo. Calibrar con más mediciones por método/tipo.'
  FROM public.size_families f
 WHERE f.code = 'femenino';

INSERT INTO public.fit_rule_profiles (
  rule_set_id, code, label, classification, dev_min_cm, dev_max_cm, suggested_shift, sort_order
)
SELECT rs.id, p.code, p.label, p.classification, p.dev_min, p.dev_max, p.shift, p.ord
  FROM public.fit_rule_sets rs
  CROSS JOIN (VALUES
    -- A ≤ -1.05 | B (-1.05,-0.35] | C (-0.35,+0.35) | D ≥ +0.35
    -- Desvíos ≤ -1.75 exigen revisión adicional en el motor (no son otra banda).
    ('A', 'Muy chico', 'muy_chico', NULL::numeric, -1.05, -2, 10),
    ('B', 'Chico',     'chico',     -1.05,         -0.35, -1, 20),
    ('C', 'Normal',    'normal',    -0.35,          0.35,  0, 30),
    ('D', 'Grande',    'grande',     0.35,          NULL,  0, 40)
  ) AS p(code, label, classification, dev_min, dev_max, shift, ord)
 WHERE rs.code = 'default_bands' AND rs.version = 1;

-- ---------------------------------------------------------------------------
-- 8) Helper permiso (reusa products)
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

REVOKE ALL ON FUNCTION public.fn_fit_module_assert_permission(text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9) RPC catálogo
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_fit_catalog()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');

  SELECT jsonb_build_object(
    'families', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', f.id, 'code', f.code, 'name', f.name,
        'analyzer_enabled', f.analyzer_enabled, 'sort_order', f.sort_order
      ) ORDER BY f.sort_order)
      FROM public.size_families f
    ), '[]'::jsonb),
    'methods', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'code', m.code, 'name', m.name,
        'instructions', m.instructions, 'status', m.status, 'sort_order', m.sort_order
      ) ORDER BY m.sort_order)
      FROM public.size_measurement_methods m
      WHERE m.status <> 'retired'
    ), '[]'::jsonb),
    'reference_sets', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', s.id,
        'family_id', s.family_id,
        'family_code', f.code,
        'kind', s.kind,
        'method_id', s.method_id,
        'method_code', m.code,
        'shoe_type', s.shoe_type,
        'fit_baseline', s.fit_baseline,
        'status', s.status,
        'version', s.version,
        'name', s.name,
        'notes', s.notes,
        'rows', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id', r.id,
            'position', r.position,
            'size_label', r.size_label,
            'size_key', r.size_key,
            'size_num', r.size_num,
            'is_double', r.is_double,
            'measure_cm', r.measure_cm,
            'origin', r.origin
          ) ORDER BY r.position)
          FROM public.size_reference_rows r
          WHERE r.set_id = s.id
        ), '[]'::jsonb)
      ) ORDER BY f.sort_order, s.kind, s.shoe_type, s.version DESC)
      FROM public.size_reference_sets s
      JOIN public.size_families f ON f.id = s.family_id
      LEFT JOIN public.size_measurement_methods m ON m.id = s.method_id
      WHERE s.status <> 'retired'
    ), '[]'::jsonb),
    'rule_sets', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', rs.id,
        'family_id', rs.family_id,
        'family_code', f.code,
        'code', rs.code,
        'name', rs.name,
        'status', rs.status,
        'version', rs.version,
        'consistency_tol_cm', rs.consistency_tol_cm,
        'progression_cm', rs.progression_cm,
        'notes', rs.notes,
        'profiles', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'code', p.code,
            'label', p.label,
            'classification', p.classification,
            'dev_min_cm', p.dev_min_cm,
            'dev_max_cm', p.dev_max_cm,
            'suggested_shift', p.suggested_shift,
            'sort_order', p.sort_order
          ) ORDER BY p.sort_order)
          FROM public.fit_rule_profiles p
          WHERE p.rule_set_id = rs.id
        ), '[]'::jsonb)
      ) ORDER BY rs.version DESC)
      FROM public.fit_rule_sets rs
      LEFT JOIN public.size_families f ON f.id = rs.family_id
      WHERE rs.status <> 'retired'
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- ---------------------------------------------------------------------------
-- 10) RPC guardar análisis + decidir
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rpc_admin_save_size_analysis(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_family public.size_families%ROWTYPE;
  v_method public.size_measurement_methods%ROWTYPE;
  v_shoe_set public.size_reference_sets%ROWTYPE;
  v_foot_set public.size_reference_sets%ROWTYPE;
  v_rule public.fit_rule_sets%ROWTYPE;
  v_analysis_id uuid;
  v_auto jsonb;
  v_meas jsonb;
  v_row jsonb;
  v_i int := 0;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('edit');

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: payload inválido' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_family
    FROM public.size_families
   WHERE code = lower(btrim(coalesce(p_payload->>'family_code', '')));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIT_MODULE_FAMILY: familia desconocida' USING ERRCODE = 'P0001';
  END IF;
  IF NOT v_family.analyzer_enabled THEN
    RAISE EXCEPTION 'FIT_MODULE_FAMILY: esta familia no usa el analizador de calzado'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_method
    FROM public.size_measurement_methods
   WHERE code = lower(btrim(coalesce(p_payload->>'method_code', 'plantilla_interna')))
     AND status <> 'retired';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIT_MODULE_METHOD: método desconocido' USING ERRCODE = 'P0001';
  END IF;

  -- Set shoe activo compatible
  SELECT s.* INTO v_shoe_set
    FROM public.size_reference_sets s
   WHERE s.family_id = v_family.id
     AND s.kind = 'shoe'
     AND s.method_id = v_method.id
     AND s.shoe_type = coalesce(p_payload->>'shoe_type', 'cerrado')
     AND s.status <> 'retired'
   ORDER BY s.version DESC
   LIMIT 1;

  SELECT s.* INTO v_foot_set
    FROM public.size_reference_sets s
   WHERE s.family_id = v_family.id
     AND s.kind = 'foot'
     AND s.status <> 'retired'
   ORDER BY s.version DESC
   LIMIT 1;

  SELECT rs.* INTO v_rule
    FROM public.fit_rule_sets rs
   WHERE rs.status = 'active'
     AND (rs.family_id = v_family.id OR rs.family_id IS NULL)
   ORDER BY CASE WHEN rs.family_id = v_family.id THEN 0 ELSE 1 END, rs.version DESC
   LIMIT 1;

  v_auto := coalesce(p_payload->'auto_result', '{}'::jsonb);
  v_meas := coalesce(p_payload->'measurements', '[]'::jsonb);

  INSERT INTO public.size_analyses (
    family_id, shoe_type, base_type, method_id, manufacturer, supplier,
    shoe_reference_set_id, foot_reference_set_id, rule_set_id,
    reference_status, engine_id,
    auto_profile_code, auto_suggested_shift, auto_aggregate_dev_cm,
    auto_warnings, auto_result,
    decision_profile_code, decision_shift, decision_source, decision_notes,
    decided_at, decided_by, created_by, updated_at
  ) VALUES (
    v_family.id,
    coalesce(p_payload->>'shoe_type', 'cerrado'),
    coalesce(p_payload->>'base_type', 'individual'),
    v_method.id,
    nullif(btrim(coalesce(p_payload->>'manufacturer', '')), ''),
    nullif(btrim(coalesce(p_payload->>'supplier', '')), ''),
    v_shoe_set.id,
    v_foot_set.id,
    v_rule.id,
    coalesce(nullif(p_payload->>'reference_status', ''), coalesce(v_shoe_set.status, 'sin_referencia')),
    coalesce(nullif(p_payload->>'engine_id', ''), 'fitAnalyze@v1'),
    nullif(p_payload->>'auto_profile_code', ''),
    CASE WHEN p_payload ? 'auto_suggested_shift'
      THEN (p_payload->>'auto_suggested_shift')::smallint ELSE NULL END,
    CASE WHEN p_payload ? 'auto_aggregate_dev_cm'
      THEN (p_payload->>'auto_aggregate_dev_cm')::numeric ELSE NULL END,
    coalesce(p_payload->'auto_warnings', '[]'::jsonb),
    v_auto,
    nullif(p_payload->>'decision_profile_code', ''),
    CASE WHEN p_payload ? 'decision_shift'
      THEN (p_payload->>'decision_shift')::smallint ELSE NULL END,
    coalesce(nullif(p_payload->>'decision_source', ''), 'pending'),
    nullif(btrim(coalesce(p_payload->>'decision_notes', '')), ''),
    CASE WHEN coalesce(p_payload->>'decision_source', 'pending') <> 'pending'
      THEN now() ELSE NULL END,
    CASE WHEN coalesce(p_payload->>'decision_source', 'pending') <> 'pending'
      THEN v_uid ELSE NULL END,
    v_uid,
    now()
  )
  RETURNING id INTO v_analysis_id;

  FOR v_row IN SELECT * FROM jsonb_array_elements(v_meas)
  LOOP
    v_i := v_i + 1;
    INSERT INTO public.size_analysis_measurements (
      analysis_id, position, size_label, size_key, measure_cm, is_double,
      ref_cm, ref_origin, dev_cm, row_status, profile_code
    ) VALUES (
      v_analysis_id,
      coalesce((v_row->>'position')::smallint, v_i::smallint),
      btrim(v_row->>'size_label'),
      lower(replace(regexp_replace(btrim(v_row->>'size_label'), '[[:space:]]+', '', 'g'), ',', '.')),
      (v_row->>'measure_cm')::numeric,
      coalesce((v_row->>'is_double')::boolean, false),
      CASE WHEN v_row ? 'ref_cm' AND v_row->>'ref_cm' IS NOT NULL
        THEN (v_row->>'ref_cm')::numeric ELSE NULL END,
      nullif(v_row->>'ref_origin', ''),
      CASE WHEN v_row ? 'dev_cm' AND v_row->>'dev_cm' IS NOT NULL
        THEN (v_row->>'dev_cm')::numeric ELSE NULL END,
      coalesce(nullif(v_row->>'row_status', ''), 'ok'),
      nullif(v_row->>'profile_code', '')
    );
  END LOOP;

  INSERT INTO public.size_analysis_events (analysis_id, event_type, payload, actor_id)
  VALUES (
    v_analysis_id,
    'created',
    jsonb_build_object(
      'family_code', v_family.code,
      'decision_source', coalesce(p_payload->>'decision_source', 'pending'),
      'auto_profile_code', p_payload->>'auto_profile_code'
    ),
    v_uid
  );

  IF coalesce(p_payload->>'decision_source', 'pending') <> 'pending' THEN
    INSERT INTO public.size_analysis_events (analysis_id, event_type, payload, actor_id)
    VALUES (
      v_analysis_id,
      'decided',
      jsonb_build_object(
        'decision_profile_code', p_payload->>'decision_profile_code',
        'decision_shift', p_payload->'decision_shift',
        'decision_source', p_payload->>'decision_source',
        'decision_notes', p_payload->>'decision_notes'
      ),
      v_uid
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_analysis_id,
    'shoe_reference_set_id', v_shoe_set.id,
    'foot_reference_set_id', v_foot_set.id,
    'rule_set_id', v_rule.id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_list_size_analyses(p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');

  RETURN coalesce((
    SELECT jsonb_agg(row_data ORDER BY created_at DESC)
    FROM (
      SELECT jsonb_build_object(
        'id', a.id,
        'family_code', f.code,
        'family_name', f.name,
        'shoe_type', a.shoe_type,
        'base_type', a.base_type,
        'method_code', m.code,
        'manufacturer', a.manufacturer,
        'supplier', a.supplier,
        'reference_status', a.reference_status,
        'auto_profile_code', a.auto_profile_code,
        'auto_suggested_shift', a.auto_suggested_shift,
        'auto_aggregate_dev_cm', a.auto_aggregate_dev_cm,
        'decision_profile_code', a.decision_profile_code,
        'decision_shift', a.decision_shift,
        'decision_source', a.decision_source,
        'decision_notes', a.decision_notes,
        'shoe_reference_set_id', a.shoe_reference_set_id,
        'rule_set_id', a.rule_set_id,
        'created_at', a.created_at,
        'decided_at', a.decided_at,
        'measurements_count', (
          SELECT count(*)::integer FROM public.size_analysis_measurements sm
          WHERE sm.analysis_id = a.id
        )
      ) AS row_data,
      a.created_at
      FROM public.size_analyses a
      JOIN public.size_families f ON f.id = a.family_id
      JOIN public.size_measurement_methods m ON m.id = a.method_id
      ORDER BY a.created_at DESC
      LIMIT v_limit
    ) q
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_get_size_analysis(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('view');

  SELECT jsonb_build_object(
    'id', a.id,
    'family_code', f.code,
    'family_name', f.name,
    'shoe_type', a.shoe_type,
    'base_type', a.base_type,
    'method_code', m.code,
    'method_name', m.name,
    'manufacturer', a.manufacturer,
    'supplier', a.supplier,
    'reference_status', a.reference_status,
    'engine_id', a.engine_id,
    'auto_profile_code', a.auto_profile_code,
    'auto_suggested_shift', a.auto_suggested_shift,
    'auto_aggregate_dev_cm', a.auto_aggregate_dev_cm,
    'auto_warnings', a.auto_warnings,
    'auto_result', a.auto_result,
    'decision_profile_code', a.decision_profile_code,
    'decision_shift', a.decision_shift,
    'decision_source', a.decision_source,
    'decision_notes', a.decision_notes,
    'shoe_reference_set_id', a.shoe_reference_set_id,
    'foot_reference_set_id', a.foot_reference_set_id,
    'rule_set_id', a.rule_set_id,
    'created_at', a.created_at,
    'updated_at', a.updated_at,
    'decided_at', a.decided_at,
    'measurements', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'position', sm.position,
        'size_label', sm.size_label,
        'measure_cm', sm.measure_cm,
        'is_double', sm.is_double,
        'ref_cm', sm.ref_cm,
        'ref_origin', sm.ref_origin,
        'dev_cm', sm.dev_cm,
        'row_status', sm.row_status,
        'profile_code', sm.profile_code
      ) ORDER BY sm.position)
      FROM public.size_analysis_measurements sm
      WHERE sm.analysis_id = a.id
    ), '[]'::jsonb),
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', e.id,
        'event_type', e.event_type,
        'payload', e.payload,
        'created_at', e.created_at
      ) ORDER BY e.created_at)
      FROM public.size_analysis_events e
      WHERE e.analysis_id = a.id
    ), '[]'::jsonb)
  )
  INTO v_result
  FROM public.size_analyses a
  JOIN public.size_families f ON f.id = a.family_id
  JOIN public.size_measurement_methods m ON m.id = a.method_id
  WHERE a.id = p_id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'FIT_MODULE_NOT_FOUND: análisis inexistente' USING ERRCODE = 'P0001';
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_admin_fit_catalog() FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_save_size_analysis(jsonb) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_list_size_analyses(integer) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.rpc_admin_get_size_analysis(uuid) FROM PUBLIC, anon, service_role;

GRANT EXECUTE ON FUNCTION public.rpc_admin_fit_catalog() TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_save_size_analysis(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_list_size_analyses(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_get_size_analysis(uuid) TO authenticated;

COMMIT;
