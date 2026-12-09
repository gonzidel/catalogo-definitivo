-- 389: Guías de talles de FyL creadas en Mercado Libre.
--
-- Una guía de ML es por (género, marca): ML exige GENDER y BRAND a nivel de guía. Por eso una
-- tabla de talles de FyL (size_charts) puede tener varias guías en ML. Esta tabla es:
--   1) la cola de solicitudes aprobadas (status = 'pending'): la Edge Function meli-chart solo crea en
--      ML lo que figure acá, nunca lo que reciba por parámetro (no hay endpoint público de creación libre);
--   2) el mapeo posterior FyL -> ML (ml_chart_id y el id de fila de ML de cada talle), que el publicador
--      usa para completar SIZE_GRID_ID y SIZE_GRID_ROW_ID.
-- Solo service_role. Estado: aplicada a fyl-core el 2026-10-27.

CREATE TABLE IF NOT EXISTS public.meli_size_charts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  size_chart_id      uuid NOT NULL REFERENCES public.size_charts(id) ON DELETE RESTRICT,
  size_chart_version integer NOT NULL,
  domain_id          text NOT NULL CHECK (domain_id ~ '^[A-Z0-9_]{2,60}$'),
  gender             text NOT NULL CHECK (gender IN ('mujer', 'hombre', 'ninas', 'ninos')),
  brand              text NOT NULL CHECK (char_length(brand) BETWEEN 1 AND 255 AND brand = btrim(brand)),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'created', 'error')),
  ml_chart_id        text,
  ml_rows            jsonb,
  ml_response        jsonb,
  error              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (size_chart_id, size_chart_version, gender, brand)
);

COMMENT ON TABLE public.meli_size_charts IS
  '389: guías de talles de FyL en Mercado Libre. pending = solicitud aprobada para crear; created = ya existe en ML (ml_chart_id, ml_rows: talle -> id de fila).';

ALTER TABLE public.meli_size_charts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meli_size_charts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.meli_size_charts TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'meli_size_charts_set_updated_at') THEN
    CREATE TRIGGER meli_size_charts_set_updated_at
      BEFORE UPDATE ON public.meli_size_charts
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;
