-- Rollback de 413_product_search_profiles_anon_grant.sql
REVOKE SELECT ON TABLE public.product_search_profiles FROM anon;
