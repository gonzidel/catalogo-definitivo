-- Fixture mínimo aislado para ensayo de 421/422.
-- NO contiene datos de producción. Sin PII. Sin stock real.
-- Destino: contenedor Docker local fyl-fit-essay-422 (puerto 55432).

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY
);

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

-- Permisos stub (ensayo): el usuario de prueba tiene products view/edit.
CREATE OR REPLACE FUNCTION public.has_permission(
  p_uid uuid,
  p_resource text,
  p_action text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  IF p_uid IS NULL THEN
    RETURN false;
  END IF;
  IF p_resource = 'products' AND p_action IN ('view', 'edit') THEN
    RETURN true;
  END IF;
  RETURN false;
END;
$$;

CREATE TABLE IF NOT EXISTS public.admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category text NOT NULL DEFAULT 'Calzado',
  handle text NOT NULL,
  name text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'draft',
  meli_enabled boolean NOT NULL DEFAULT false,
  size_chart_id uuid,
  weight_kg numeric,
  width_cm numeric,
  height_cm numeric,
  length_cm numeric,
  capellada_material_id uuid,
  base_material_id uuid,
  base_altura_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT products_handle_unique UNIQUE (handle)
);

CREATE TABLE IF NOT EXISTS public.product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sku text NOT NULL,
  color text,
  active boolean NOT NULL DEFAULT true,
  price numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_variants_sku_unique UNIQUE (sku)
);

CREATE TABLE IF NOT EXISTS public.variant_sizes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id uuid NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE,
  size text NOT NULL,
  stock integer NOT NULL DEFAULT 0,
  qr_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT variant_sizes_variant_size_unique UNIQUE (variant_id, size)
);

-- Stub mínimo compatible con 378 (requerido por 420/422 FKs)
CREATE TABLE IF NOT EXISTS public.size_charts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  measure_type text NOT NULL DEFAULT 'largo_plantilla',
  notes text,
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT size_charts_name_check
    CHECK (char_length(name) BETWEEN 1 AND 80 AND name = btrim(name) AND name !~ '[[:space:]]{2,}'),
  CONSTRAINT size_charts_measure_type_check
    CHECK (measure_type IN ('largo_plantilla', 'largo_pie')),
  CONSTRAINT size_charts_notes_check
    CHECK (notes IS NULL OR char_length(notes) <= 500),
  CONSTRAINT size_charts_version_check
    CHECK (version >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_size_charts_name_lower ON public.size_charts (lower(name));

CREATE TABLE IF NOT EXISTS public.size_chart_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  size_chart_id uuid NOT NULL REFERENCES public.size_charts(id) ON DELETE CASCADE,
  position smallint NOT NULL,
  size_label text NOT NULL,
  size_key text GENERATED ALWAYS AS
    (lower(replace(regexp_replace(size_label, '[[:space:]]+', '', 'g'), ',', '.'))) STORED,
  measure_cm numeric(5,2),
  CONSTRAINT size_chart_rows_position_check CHECK (position BETWEEN 1 AND 40),
  CONSTRAINT size_chart_rows_label_check
    CHECK (char_length(size_label) BETWEEN 1 AND 12 AND size_label = btrim(size_label)),
  CONSTRAINT size_chart_rows_measure_check
    CHECK (measure_cm IS NULL OR (measure_cm >= 5 AND measure_cm <= 40)),
  CONSTRAINT size_chart_rows_chart_key_unique UNIQUE (size_chart_id, size_key),
  CONSTRAINT size_chart_rows_chart_position_unique UNIQUE (size_chart_id, position)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'products_size_chart_id_fkey'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_size_chart_id_fkey
      FOREIGN KEY (size_chart_id) REFERENCES public.size_charts(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- Guard ML stub (equivalente a 385) para ensayo de bloqueos backend
CREATE OR REPLACE FUNCTION public.fn_product_meli_missing_for(p public.products)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_missing text[] := ARRAY[]::text[];
BEGIN
  IF p.category IS DISTINCT FROM 'Calzado' THEN
    RETURN ARRAY['categoria_no_soportada'];
  END IF;
  IF p.size_chart_id IS NULL THEN
    v_missing := array_append(v_missing, 'tabla_de_talles');
  END IF;
  IF p.weight_kg IS NULL OR p.weight_kg <= 0 THEN
    v_missing := array_append(v_missing, 'peso');
  END IF;
  RETURN v_missing;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.fn_product_meli_missing(p_product_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_row public.products;
BEGIN
  SELECT * INTO v_row FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RETURN ARRAY['producto_inexistente'];
  END IF;
  RETURN public.fn_product_meli_missing_for(v_row);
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
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_products_meli_enabled_guard ON public.products;
CREATE TRIGGER trg_products_meli_enabled_guard
  BEFORE INSERT OR UPDATE OF meli_enabled, category, size_chart_id, weight_kg, width_cm,
    height_cm, length_cm, capellada_material_id, base_material_id, base_altura_id
  ON public.products
  FOR EACH ROW
  WHEN (NEW.meli_enabled)
  EXECUTE FUNCTION public.fn_products_meli_enabled_guard();

-- Usuario de ensayo
INSERT INTO auth.users (id)
VALUES ('11111111-1111-1111-1111-111111111111')
ON CONFLICT DO NOTHING;

INSERT INTO public.admins (user_id)
VALUES ('11111111-1111-1111-1111-111111111111')
ON CONFLICT DO NOTHING;

-- Producto "existente" para verificar no-regresión de talles/SKU/QR/stock
INSERT INTO public.products (id, category, handle, name, status, meli_enabled)
VALUES (
  '22222222-2222-2222-2222-222222222222',
  'Calzado',
  'ensayo-existente-keep',
  'ENSAYO EXISTENTE KEEP',
  'active',
  false
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.product_variants (id, product_id, sku, color, active, price)
VALUES (
  '33333333-3333-3333-3333-333333333333',
  '22222222-2222-2222-2222-222222222222',
  'ENSAYO-KEEP-NEGRO',
  'Negro',
  true,
  10000
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.variant_sizes (variant_id, size, stock, qr_code)
VALUES
  ('33333333-3333-3333-3333-333333333333', '36', 4, 'QR-ENSAYO-36'),
  ('33333333-3333-3333-3333-333333333333', '37', 5, 'QR-ENSAYO-37'),
  ('33333333-3333-3333-3333-333333333333', '38', 3, 'QR-ENSAYO-38')
ON CONFLICT (variant_id, size) DO NOTHING;

COMMIT;
