-- 425_ROLLBACK_order_items_deferred_stock_pending.sql
-- Atención: quitar la columna rompe de nuevo rpc_mark_order_item_waiting_source (423).

DROP TRIGGER IF EXISTS trg_order_items_set_deferred_pending ON public.order_items;
DROP FUNCTION IF EXISTS public.fn_order_items_set_deferred_pending();

ALTER TABLE public.order_items
  DROP COLUMN IF EXISTS deferred_stock_pending;
