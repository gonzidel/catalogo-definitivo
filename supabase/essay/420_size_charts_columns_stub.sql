-- Stub aditivo de 420 SOLO para ensayo aislado de calces.
-- Aplica las columnas de identidad en size_charts sin tocar meli_*,
-- onboard/publish, ni datos de producción.
-- El 420 completo NO se aplica aquí (depende de meli_size_charts y Edge ML).

BEGIN;

ALTER TABLE public.size_charts
  ADD COLUMN IF NOT EXISTS table_content_hash text,
  ADD COLUMN IF NOT EXISTS guide_content_hash text,
  ADD COLUMN IF NOT EXISTS ml_revision integer,
  ADD COLUMN IF NOT EXISTS algorithm_id text NOT NULL DEFAULT 'mapFootToSizes@v1';

COMMENT ON COLUMN public.size_charts.table_content_hash IS
  '420-stub ensayo: hash local (sin recomputo ML).';
COMMENT ON COLUMN public.size_charts.guide_content_hash IS
  '420-stub ensayo: hash guía ML (sin recomputo).';
COMMENT ON COLUMN public.size_charts.ml_revision IS
  '420-stub ensayo: revisión ML nullable.';
COMMENT ON COLUMN public.size_charts.algorithm_id IS
  '420-stub ensayo: algorithm_id default mapFootToSizes@v1.';

COMMIT;
