-- 399: Ajuste de plantilla a pie para la guía de talles de Mercado Libre.
--
-- ML pide el LARGO DEL PIE (un pie de talle 36 estándar mide ~22,5 cm). Las tablas de talles de FyL pueden ser de
-- "largo de plantilla" (size_charts.measure_type = 'largo_plantilla'): al armar la guía de ML y la descripción se
-- resta este ajuste (NEGOCIO CONFIRMADO 2026-10-28: 24 cm de plantilla = 22,5 cm de pie, o sea 1,5 cm).
-- Las tablas de tipo 'largo_pie' no se tocan. La guía es por modelo: un calzado que calza chico o grande se resuelve
-- con la medida real de cada talle en su propia tabla, no con relabeling de talles.
-- Estado: aplicada a fyl-core el 2026-10-28.

alter table public.meli_settings
  add column if not exists insole_to_foot_cm numeric(4,2) not null default 1.5
  check (insole_to_foot_cm >= 0 and insole_to_foot_cm <= 5);

comment on column public.meli_settings.insole_to_foot_cm is
  '399: cm que se restan al largo de plantilla para obtener el largo del pie que pide la guía de talles de ML.';
