-- Rollback 436: saca los triggers de sincronización del total.
-- No deshace los totales ya corregidos (son el total canónico).

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_order_items_sync_total_ins_del ON public.order_items;
DROP TRIGGER IF EXISTS trg_order_items_sync_total_upd ON public.order_items;
DROP TRIGGER IF EXISTS trg_orders_sync_total_on_close ON public.orders;

DROP FUNCTION IF EXISTS public.trg_order_items_sync_order_total();
DROP FUNCTION IF EXISTS public.trg_orders_sync_total_on_close();
DROP FUNCTION IF EXISTS public.fn_order_sync_total(uuid);

COMMIT;
