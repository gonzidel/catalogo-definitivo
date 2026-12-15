-- 424_transport_coverage_sede_posadas.sql
--
-- 1) Posadas (Misiones) entra en destinos_transporte (SEDE), confirmado por el
--    negocio el 2026-10-26 (caso Angela Viviana Marchessini, pedido A58245).
-- 2) Aliases de localidad que la web/perfiles usan y que deben caer en SEDE:
--    Castelli (= Juan José Castelli), El Dorado (= Eldorado),
--    Ingeniero Guillermo N. Juarez (= Ingeniero Juárez),
--    Leandro N Alem / Mariano I Loza (sin punto; el bot no strippea '.').
--
-- La web: client/transportes-data.js (normalize sin puntos + filas alias).
-- Esta migración sincroniza public.transport_coverage (bot / fn_transportes_disponibles).
--
-- Posadas ya estaba aplicada en fyl-core (2026-10-26). El resto es idempotente.
-- Si se re-ejecuta 360 (DELETE + seed), volver a correr esta.
--
-- Rollback: 424_ROLLBACK_transport_coverage_sede_posadas.sql

INSERT INTO public.transport_coverage (source, provincia, localidad, transporte)
SELECT v.source, v.provincia, v.localidad, v.transporte
  FROM (VALUES
    ('sede', 'Misiones', 'Posadas', 'SEDE'),
    ('sede', 'Chaco', 'Castelli', 'SEDE'),
    ('sede', 'Misiones', 'El Dorado', 'SEDE'),
    ('sede', 'Formosa', 'Ingeniero Guillermo N. Juarez', 'SEDE'),
    ('sede', 'Misiones', 'Leandro N Alem', 'SEDE'),
    ('sede', 'Corrientes', 'Mariano I Loza', 'SEDE')
  ) AS v(source, provincia, localidad, transporte)
 WHERE NOT EXISTS (
   SELECT 1
     FROM public.transport_coverage tc
    WHERE tc.source = v.source
      AND public.fn_transport_coverage_normalize_locality(tc.provincia)
          = public.fn_transport_coverage_normalize_locality(v.provincia)
      AND public.fn_transport_coverage_normalize_locality(tc.localidad)
          = public.fn_transport_coverage_normalize_locality(v.localidad)
 );

DO $$
DECLARE
  v_result text[];
BEGIN
  v_result := public.fn_transportes_disponibles('Misiones', 'Posadas');
  IF v_result <> ARRAY['SEDE'] THEN
    RAISE EXCEPTION '424 FAIL: Posadas (Misiones) esperaba {SEDE}, dio %', v_result;
  END IF;

  v_result := public.fn_transportes_disponibles('Chaco', 'Castelli');
  IF v_result <> ARRAY['SEDE'] THEN
    RAISE EXCEPTION '424 FAIL: Castelli (Chaco) esperaba {SEDE}, dio %', v_result;
  END IF;

  v_result := public.fn_transportes_disponibles('Misiones', 'El Dorado');
  IF v_result <> ARRAY['SEDE'] THEN
    RAISE EXCEPTION '424 FAIL: El Dorado (Misiones) esperaba {SEDE}, dio %', v_result;
  END IF;

  v_result := public.fn_transportes_disponibles('Formosa', 'Ingeniero Guillermo N. Juarez');
  IF v_result <> ARRAY['SEDE'] THEN
    RAISE EXCEPTION '424 FAIL: Ingeniero Guillermo N. Juarez esperaba {SEDE}, dio %', v_result;
  END IF;

  v_result := public.fn_transportes_disponibles('Misiones', 'LEANDRO N ALEM');
  IF v_result <> ARRAY['SEDE'] THEN
    RAISE EXCEPTION '424 FAIL: LEANDRO N ALEM esperaba {SEDE}, dio %', v_result;
  END IF;

  v_result := public.fn_transportes_disponibles('Corrientes', 'MARIANO I LOZA');
  IF v_result <> ARRAY['SEDE'] THEN
    RAISE EXCEPTION '424 FAIL: MARIANO I LOZA esperaba {SEDE}, dio %', v_result;
  END IF;
END $$;
