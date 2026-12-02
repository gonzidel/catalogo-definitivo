-- 413_product_search_profiles_anon_grant.sql
-- NO APLICADA EN PRODUCCION (preparada 2026-12-02). Requiere aprobacion explicita (FYL-Supabase-Production-Safety).
--
-- Problema verificado 2026-12-02 en www: el visitante sin login recibe HTTP 401 al leer
-- product_search_profiles_public (vista security_invoker=true). Sin permiso de columnas en la tabla base,
-- los perfiles IA (fiesta, hombre araña, etc.) no llegan al buscador del visitante.
-- La migracion 409 pretendia este GRANT; en vivo no esta efectivo.
--
-- Objetos: public.product_search_profiles (GRANT de columnas a anon).
-- Riesgo: medio-bajo. RLS (policy product_search_profiles_anon_select_approved) limita a filas status='approved';
--   no se expone ninguna columna interna (no hay costos ni datos de clientes en esa tabla).
-- Por que `status`: la vista filtra WHERE status='approved'; con security_invoker Postgres exige permiso
--   de lectura sobre esa columna aunque no se devuelva. Solo vera el valor 'approved' (la policy filtra el resto).
-- Rollback: 413_ROLLBACK_product_search_profiles_anon_grant.sql.

GRANT SELECT (
  articulo,
  search_terms,
  style_terms,
  occasion_terms,
  color_families,
  audience,
  season,
  status
) ON TABLE public.product_search_profiles TO anon;

-- Verificacion (solo lectura; tras aplicar, la vista debe responder 200 a anon):
--   GET /rest/v1/product_search_profiles_public?select=articulo&limit=1  (apikey anon)
-- SELECT has_any_column_privilege('anon', 'public.product_search_profiles', 'select');
