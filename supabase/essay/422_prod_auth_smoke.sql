-- Smoke autenticado Fases 4–5 (productos TEST draft, sin ML).
-- Requiere set_config de JWT admin en la misma sesión.

SELECT set_config('request.jwt.claim.sub', '08fc7dd0-c9cb-40cf-bc62-d091b3b57bb4', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

INSERT INTO public.products (id, category, handle, name, status, meli_enabled)
VALUES (
  'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001',
  'Calzado',
  'test-fase45-cutover-keep',
  'TEST FASE45 CUTOVER KEEP',
  'draft',
  false
)
ON CONFLICT (id) DO UPDATE SET status = 'draft', meli_enabled = false;

INSERT INTO public.product_variants (id, product_id, sku, color, active, price)
VALUES (
  'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0002',
  'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001',
  'TEST-F45-KEEP-NEG',
  'Negro',
  true,
  1000
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.variant_sizes (variant_id, size, qr_code)
VALUES
  ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0002', '36', 'QR-TEST-F45-36'),
  ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0002', '37', 'QR-TEST-F45-37'),
  ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0002', '38', 'QR-TEST-F45-38')
ON CONFLICT (variant_id, size) DO NOTHING;

SELECT public.rpc_admin_assign_product_fit(jsonb_build_object(
  'product_id', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001',
  'family_code', 'femenino',
  'profile_code', 'C',
  'numbering_policy', 'keep_original',
  'suggested_shift', 0,
  'reference_status', 'provisional',
  'source', 'direct_profile',
  'reason', 'Smoke cutover Fases 4-5 keep_original',
  'allow_overwrite', true
)) AS assign_keep;

SELECT
  public.rpc_admin_get_product_fit('aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001'::uuid)
    -> 'assignment' ->> 'numbering_policy' AS policy,
  public.rpc_admin_get_product_fit('aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001'::uuid)
    -> 'assignment' ->> 'profile_code' AS profile;

SELECT jsonb_array_length(public.rpc_admin_list_fit_reusable_configs()) AS n_configs;
SELECT jsonb_array_length(public.rpc_admin_search_products_for_fit('TEST FASE45', 10)) AS n_search;
SELECT public.rpc_admin_fit_ml_preflight('aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001'::uuid) AS preflight;

-- Bulk preview with keep_original config (fem-perfil-c)
SELECT public.rpc_admin_preview_bulk_fit_assign(jsonb_build_object(
  'product_ids', jsonb_build_array('aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001'),
  'config_code', 'fem-perfil-c'
)) AS bulk_preview;

SELECT public.rpc_admin_clear_product_fit(
  'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001'::uuid,
  'cleanup smoke keep'
) AS cleared;

-- Integrity: existing active products / sizes unchanged fingerprint helper
SELECT count(*)::int AS n_variant_sizes FROM public.variant_sizes;
SELECT count(*)::int AS n_assignments FROM public.product_fit_assignments;
SELECT 'AUTH_SMOKE_KEEP_DONE' AS status;
