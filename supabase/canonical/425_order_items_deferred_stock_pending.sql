-- 425_order_items_deferred_stock_pending.sql
--
-- Causa (2026-12-15): al marcar un ítem en espera desde /orders (pregunta al
-- local), rpc_mark_order_item_waiting_source (redefinida en 423) lee/escribe
-- order_items.deferred_stock_pending. Esa columna se introdujo en 312 pero
-- NUNCA estuvo en fyl-core → error en runtime:
--   record "v_row" has no field "deferred_stock_pending"
-- (CREATE OR REPLACE FUNCTION no valida columnas al crear; falla al ejecutar.)
--
-- Este parche aplica solo lo mínimo de 312 para desbloquear espera/depósito:
-- columna + backfill + trigger de nuevos awaiting_apartado en retiro diferido.
-- No reescribe el resto de RPCs de 312 (ya viven en versiones posteriores / 423).
--
-- Rollback: 425_ROLLBACK_order_items_deferred_stock_pending.sql

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS deferred_stock_pending boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.order_items.deferred_stock_pending IS
  'Zona retiro diferido: true mientras el stock físico aún no se comprometió. '
  'Marcar espera desde awaiting_apartado deja phantom sources; commit al apartar/confirmar en Espera.';

-- Backfill ítems awaiting_apartado en pedidos deferred
UPDATE public.order_items oi
SET deferred_stock_pending = true
FROM public.orders o
WHERE oi.order_id = o.id
  AND coalesce(o.local_deferred_pickup, false) = true
  AND lower(trim(coalesce(oi.status, ''))) = 'awaiting_apartado'
  AND coalesce(oi.deferred_stock_pending, false) = false;

-- Nuevos ítems awaiting_apartado en checkout deferred
CREATE OR REPLACE FUNCTION public.fn_order_items_set_deferred_pending()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF lower(trim(coalesce(NEW.status, ''))) = 'awaiting_apartado'
     AND coalesce(NEW.deferred_stock_pending, false) = false
     AND NEW.order_id IS NOT NULL
  THEN
    IF EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = NEW.order_id
        AND coalesce(o.local_deferred_pickup, false) = true
    ) THEN
      NEW.deferred_stock_pending := true;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_order_items_set_deferred_pending ON public.order_items;
CREATE TRIGGER trg_order_items_set_deferred_pending
  BEFORE INSERT OR UPDATE OF status ON public.order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_order_items_set_deferred_pending();

REVOKE ALL ON FUNCTION public.fn_order_items_set_deferred_pending() FROM public;
REVOKE ALL ON FUNCTION public.fn_order_items_set_deferred_pending() FROM anon;
REVOKE ALL ON FUNCTION public.fn_order_items_set_deferred_pending() FROM authenticated;

-- Smoke: la RPC de espera puede leer el campo (no marca ítems reales).
DO $$
DECLARE
  v_has boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'order_items'
      AND column_name = 'deferred_stock_pending'
  ) INTO v_has;
  IF NOT v_has THEN
    RAISE EXCEPTION '425 FAIL: order_items.deferred_stock_pending no existe tras ALTER';
  END IF;
END $$;
