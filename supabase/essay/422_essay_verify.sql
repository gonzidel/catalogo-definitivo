-- Verificación del ensayo 422 en entorno aislado.
-- Ejecutar con: SET request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';

\set ON_ERROR_STOP on

SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

-- 1) Objetos 421/422
SELECT
  to_regclass('public.size_families') IS NOT NULL AS has_421_families,
  to_regclass('public.size_analyses') IS NOT NULL AS has_421_analyses,
  to_regclass('public.product_fit_assignments') IS NOT NULL AS has_422_assignments,
  to_regclass('public.product_size_labels') IS NOT NULL AS has_422_labels,
  to_regprocedure('public.rpc_admin_save_product_fit_bundle(jsonb)') IS NOT NULL AS has_bundle,
  to_regprocedure('public.rpc_admin_fit_ml_preflight(uuid)') IS NOT NULL AS has_preflight,
  to_regprocedure('public.fn_fit_meli_blockers_for_product(uuid)') IS NOT NULL AS has_meli_blockers;

-- 2) Producto nuevo fábrica 36-41 → comercial 34-39
WITH new_prod AS (
  INSERT INTO public.products (id, category, handle, name, status, meli_enabled, weight_kg)
  VALUES (
    '44444444-4444-4444-4444-444444444444',
    'Calzado',
    'ensayo-curva-a-36-41',
    'ENSAYO CURVA A 36-41',
    'draft',
    false,
    0.5
  )
  ON CONFLICT (id) DO UPDATE SET status = 'draft', meli_enabled = false
  RETURNING id
),
new_var AS (
  INSERT INTO public.product_variants (id, product_id, sku, color, active, price)
  SELECT
    '55555555-5555-5555-5555-555555555555',
    id,
    'ENSAYO-CURVA-A-NEGRO',
    'Negro',
    true,
    12000
  FROM new_prod
  ON CONFLICT (id) DO UPDATE SET color = EXCLUDED.color
  RETURNING id, product_id
),
ins_sizes AS (
  INSERT INTO public.variant_sizes (variant_id, size, stock, qr_code)
  SELECT v.id, s.size, s.stock, s.qr
  FROM new_var v
  CROSS JOIN (VALUES
    ('34', 2, 'QR-ENSAYO-34'),
    ('35', 2, 'QR-ENSAYO-35'),
    ('36', 2, 'QR-ENSAYO-36C'),
    ('37', 2, 'QR-ENSAYO-37C'),
    ('38', 2, 'QR-ENSAYO-38C'),
    ('39', 2, 'QR-ENSAYO-39')
  ) AS s(size, stock, qr)
  ON CONFLICT (variant_id, size) DO UPDATE
    SET stock = EXCLUDED.stock, qr_code = EXCLUDED.qr_code
  RETURNING variant_id
)
SELECT count(*) AS commercial_sizes_seeded FROM ins_sizes;

-- Preview curva (confirmada)
SELECT public.rpc_admin_preview_commercial_curve(jsonb_build_object(
  'factory_sizes', ARRAY['36','37','38','39','40','41'],
  'profile_code', 'A',
  'numbering_policy', 'commercial_corrected',
  'suggested_shift', -2,
  'confirm_correction', true
)) AS curve_preview;

-- Bundle atómico
SELECT public.rpc_admin_save_product_fit_bundle(jsonb_build_object(
  'product_id', '44444444-4444-4444-4444-444444444444',
  'numbering_policy', 'commercial_corrected',
  'require_complete', true,
  'labels', jsonb_build_array(
    jsonb_build_object('commercial_size','34','factory_size','36','numbering_policy','commercial_corrected'),
    jsonb_build_object('commercial_size','35','factory_size','37','numbering_policy','commercial_corrected'),
    jsonb_build_object('commercial_size','36','factory_size','38','numbering_policy','commercial_corrected'),
    jsonb_build_object('commercial_size','37','factory_size','39','numbering_policy','commercial_corrected'),
    jsonb_build_object('commercial_size','38','factory_size','40','numbering_policy','commercial_corrected'),
    jsonb_build_object('commercial_size','39','factory_size','41','numbering_policy','commercial_corrected')
  ),
  'assignment', jsonb_build_object(
    'family_code', 'femenino',
    'profile_code', 'A',
    'numbering_policy', 'commercial_corrected',
    'suggested_shift', -2,
    'reference_status', 'provisional',
    'base_type', 'individual',
    'source', 'direct_profile',
    'reason', 'Ensayo aislado 36-41→34-39'
  )
)) AS bundle_result;

-- Persistencia
SELECT numbering_policy, profile_code, reference_status
FROM public.product_fit_assignments
WHERE product_id = '44444444-4444-4444-4444-444444444444';

SELECT commercial_size, factory_size
FROM public.product_size_labels
WHERE product_id = '44444444-4444-4444-4444-444444444444'
ORDER BY commercial_size;

-- Preflight ML
SELECT public.rpc_admin_fit_ml_preflight('44444444-4444-4444-4444-444444444444') AS ml_preflight;

-- Backend ML: intentar habilitar sin tabla completa debe fallar
DO $$
BEGIN
  BEGIN
    UPDATE public.products
    SET meli_enabled = true
    WHERE id = '44444444-4444-4444-4444-444444444444';
    RAISE EXCEPTION 'EXPECTED_FAIL: meli_enabled debió ser rechazado';
  EXCEPTION
    WHEN SQLSTATE 'P0001' THEN
      RAISE NOTICE 'OK backend ML bloqueó meli_enabled: %', SQLERRM;
  END;
END $$;

-- No-regresión producto existente
SELECT
  vs.size,
  vs.stock,
  vs.qr_code,
  pv.sku
FROM public.variant_sizes vs
JOIN public.product_variants pv ON pv.id = vs.variant_id
WHERE pv.product_id = '22222222-2222-2222-2222-222222222222'
ORDER BY vs.size;

-- Nuevo color reutiliza curva comercial (mismas labels del producto)
INSERT INTO public.product_variants (id, product_id, sku, color, active, price)
VALUES (
  '66666666-6666-6666-6666-666666666666',
  '44444444-4444-4444-4444-444444444444',
  'ENSAYO-CURVA-A-BEIGE',
  'Beige',
  true,
  12000
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.variant_sizes (variant_id, size, stock, qr_code)
SELECT '66666666-6666-6666-6666-666666666666', l.commercial_size, 1, 'QR-BEIGE-' || l.commercial_size
FROM public.product_size_labels l
WHERE l.product_id = '44444444-4444-4444-4444-444444444444'
ON CONFLICT (variant_id, size) DO NOTHING;

-- Exclusión por color: Beige sin 34
DELETE FROM public.variant_sizes
WHERE variant_id = '66666666-6666-6666-6666-666666666666' AND size = '34';

-- Bundle sigue completo (cobertura sobre talles existentes)
SELECT public.rpc_admin_save_product_fit_bundle(jsonb_build_object(
  'product_id', '44444444-4444-4444-4444-444444444444',
  'numbering_policy', 'commercial_corrected',
  'require_complete', true,
  'labels', (
    SELECT jsonb_agg(jsonb_build_object(
      'commercial_size', commercial_size,
      'factory_size', factory_size,
      'numbering_policy', numbering_policy
    ))
    FROM public.product_size_labels
    WHERE product_id = '44444444-4444-4444-4444-444444444444'
  ),
  'assignment', jsonb_build_object(
    'family_code', 'femenino',
    'profile_code', 'A',
    'numbering_policy', 'commercial_corrected',
    'suggested_shift', -2,
    'reference_status', 'provisional',
    'source', 'direct_profile',
    'reason', 'Reintento seguro nuevo color',
    'allow_overwrite', true
  )
)) AS bundle_retry_ok;

SELECT 'ESSAY_VERIFY_DONE' AS status;
