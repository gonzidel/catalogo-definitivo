-- 385_ROLLBACK_product_meli_enabled.sql
-- Revierte 385. Los productos habilitados dejan de tener el flag (se pierde el dato).

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_products_meli_enabled_guard ON public.products;
DROP FUNCTION IF EXISTS public.rpc_admin_product_meli_readiness(uuid);
DROP FUNCTION IF EXISTS public.fn_products_meli_enabled_guard();
DROP FUNCTION IF EXISTS public.fn_product_meli_missing(uuid);
DROP FUNCTION IF EXISTS public.fn_product_meli_missing_for(public.products);
ALTER TABLE public.products DROP COLUMN IF EXISTS meli_enabled;

NOTIFY pgrst, 'reload schema';

COMMIT;
