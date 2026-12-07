-- Bloqueo ML backend específico FYL (equivalencias incompletas).
\set ON_ERROR_STOP on
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

-- Quitar labels dejando assignment commercial_corrected + talles
DELETE FROM public.product_size_labels
WHERE product_id = '44444444-4444-4444-4444-444444444444';

SELECT public.fn_fit_meli_blockers_for_product('44444444-4444-4444-4444-444444444444') AS fit_blockers;

SELECT public.fn_product_meli_missing('44444444-4444-4444-4444-444444444444') AS missing_with_fit;

DO $$
BEGIN
  BEGIN
    UPDATE public.products
    SET meli_enabled = true,
        weight_kg = 0.8,
        width_cm = 20,
        height_cm = 10,
        length_cm = 30
    WHERE id = '44444444-4444-4444-4444-444444444444';
    RAISE EXCEPTION 'EXPECTED_FAIL: debió bloquear por equivalencias_fit_incompletas';
  EXCEPTION
    WHEN SQLSTATE 'P0001' THEN
      IF position('equivalencias_fit_incompletas' in SQLERRM) = 0 THEN
        RAISE EXCEPTION 'EXPECTED fit blocker, got: %', SQLERRM;
      END IF;
      RAISE NOTICE 'OK fit backend blocker: %', SQLERRM;
  END;
END $$;

SELECT 'FIT_MELI_BLOCKER_OK' AS status;
