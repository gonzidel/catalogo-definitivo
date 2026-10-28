-- 388_meli_category_map.sql
--
-- Equivalencias entre los tags de FyL (Tag1 / Tag2) y la categoría de Mercado Libre (MLA).
-- La categoría de ML sale de los tags del producto; esta tabla se edita por SQL (o más adelante
-- desde el admin) y el publicador la consulta con fn_meli_category_for(product_id).
--
-- Reglas de resolución: se busca (tag1, tag2) exacto; si no existe, (tag1, sin tag2).
-- Sin equivalencia -> el publicador NO publica (no se inventa una categoría).
-- Comparación sin mayúsculas ni espacios de más. review = true: asignación dudosa, revisar.
--
-- Valores verificados el 2026-10-27 con el predictor de ML y /categories/{id}/attributes.
-- Cada categoría pide atributos distintos (p. ej. Botas no tiene FOOTWEAR_TYPE): el publicador
-- debe leer /categories/{id}/attributes y no asumir la lista de otra categoría.
-- Sin equivalencia a propósito: Niños (41 productos, categorías infantiles sin definir),
-- Colegiales, Sueco, Zapato, Plantillas, Pancha y productos sin tags.
-- Estado: aplicada a fyl-core el 2026-10-27.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.meli_category_map (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tag1             text NOT NULL,
  tag2             text,
  ml_category_id   text NOT NULL CHECK (ml_category_id ~ '^MLA[0-9]{1,10}$'),
  ml_category_name text NOT NULL,
  footwear_type    text,
  review           boolean NOT NULL DEFAULT false,
  notes            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meli_category_map_tag1_nonempty CHECK (length(btrim(tag1)) > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_meli_category_map_tags
  ON public.meli_category_map (lower(btrim(tag1)), lower(btrim(coalesce(tag2, ''))));

COMMENT ON TABLE public.meli_category_map IS
  '388: tags de FyL (Tag1/Tag2) -> categoría de Mercado Libre y tipo de calzado. review=true: asignación a revisar.';

ALTER TABLE public.meli_category_map ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS meli_category_map_admin_read ON public.meli_category_map;
CREATE POLICY meli_category_map_admin_read
  ON public.meli_category_map FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()));

REVOKE ALL ON public.meli_category_map FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.meli_category_map TO authenticated;
GRANT ALL ON public.meli_category_map TO service_role;

INSERT INTO public.meli_category_map (tag1, tag2, ml_category_id, ml_category_name, footwear_type, review, notes) VALUES
  ('Sandalia', NULL,        'MLA416005', 'Sandalias y Ojotas',       'Sandalia',  false, 'Incluye Chatita, Bajita, Goma, Gomon, Gomona y Chinela'),
  ('Sandalia', 'Ojota',     'MLA416005', 'Sandalias y Ojotas',       'Ojota',     false, NULL),
  ('Sandalia', 'Zueco',     'MLA416005', 'Sandalias y Ojotas',       'Zueco',     false, NULL),
  ('Sandalia', 'Taco',      'MLA416005', 'Sandalias y Ojotas',       'Sandalia',  true,  'Alternativa: MLA415194 Stilletos y Plataformas, tipo "Sandalias altas". Comisión medida solo en MLA416005'),
  ('Sandalia', 'Taco ancho','MLA416005', 'Sandalias y Ojotas',       'Sandalia',  true,  'Ver Sandalia/Taco'),
  ('Sandalia', 'Taco Chino','MLA416005', 'Sandalias y Ojotas',       'Sandalia',  true,  'Ver Sandalia/Taco'),
  ('Sandalia', 'Tacho Chino','MLA416005','Sandalias y Ojotas',       'Sandalia',  true,  'Ver Sandalia/Taco'),
  ('Sandalia', 'Plataforma','MLA415194', 'Stilletos y Plataformas',  'Plataformas', true, 'El predictor de ML prioriza esta categoría para sandalias plataforma'),
  ('Zapatilla',NULL,        'MLA109027', 'Zapatillas',               NULL,        false, 'Sin FOOTWEAR_TYPE en esta categoría'),
  ('Zapatilla','Alpargatas','MLA414673', 'Alpargatas',               'Alpargatas',false, NULL),
  ('Bota',     NULL,        'MLA414251', 'Botas y Botinetas',        NULL,        false, 'Sin FOOTWEAR_TYPE ni GTIN obligatorio en esta categoría'),
  ('Borcego',  NULL,        'MLA414251', 'Botas y Botinetas',        NULL,        false, NULL),
  ('Texanas',  NULL,        'MLA414251', 'Botas y Botinetas',        NULL,        false, NULL),
  ('Pantubota',NULL,        'MLA414251', 'Botas y Botinetas',        NULL,        false, NULL),
  ('Ojota',    NULL,        'MLA416005', 'Sandalias y Ojotas',       'Ojota',     false, NULL),
  ('Zueco',    NULL,        'MLA416005', 'Sandalias y Ojotas',       'Zueco',     false, NULL),
  ('Chatitas', NULL,        'MLA415192', 'Chatitas',                 'Chatitas',  false, NULL),
  ('Pantufla', NULL,        'MLA414610', 'Pantuflas',                'Pantuflas', false, NULL),
  ('Estileto', NULL,        'MLA415194', 'Stilletos y Plataformas',  'Tacos',     true,  NULL),
  ('taco',     NULL,        'MLA415194', 'Stilletos y Plataformas',  'Tacos',     true,  'Tag1 en minúscula en la base; ambiguo: revisar producto por producto'),
  ('Taco Alto',NULL,        'MLA415194', 'Stilletos y Plataformas',  'Tacos',     true,  NULL)
ON CONFLICT DO NOTHING;

-- ------------------------------
-- Resolución para un producto. Devuelve 0 filas si no hay equivalencia.
-- ------------------------------
CREATE OR REPLACE FUNCTION public.fn_meli_category_for(p_product_id uuid)
RETURNS TABLE (ml_category_id text, ml_category_name text, footwear_type text, review boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT m.ml_category_id, m.ml_category_name, m.footwear_type, m.review
    FROM public.product_tags pt
    JOIN public.tags t1 ON t1.id = pt.tag1_id
    LEFT JOIN public.tags t2 ON t2.id = pt.tag2_id
    JOIN public.meli_category_map m
      ON lower(btrim(m.tag1)) = lower(btrim(t1.name))
     AND (lower(btrim(coalesce(m.tag2, ''))) = lower(btrim(coalesce(t2.name, '')))
          OR m.tag2 IS NULL)
   WHERE pt.product_id = p_product_id
   ORDER BY (m.tag2 IS NOT NULL) DESC
   LIMIT 1;
$fn$;

REVOKE ALL ON FUNCTION public.fn_meli_category_for(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_meli_category_for(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
