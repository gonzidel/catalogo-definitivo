-- 436_order_total_sync_on_items.sql
--
-- Bug (A60622, 2026-12-26): el total guardado quedó en $1.500.200 y el mensaje
-- de cierre decía $1.452.200. Causa: orders.total_amount solo se recalcula
-- cuando alguien escribe esa columna (trg_orders_total_exclude_missing), y
-- varias funciones la escriben ANTES de terminar de tocar los renglones:
--   * rpc_split_order_item_status inserta el renglón "missing" (356 escribe el
--     total) y recién después borra el original: el total cuenta las dos líneas.
--   * rpc_cancel_order_item / rpc_cancel_order_item_units escriben el total y
--     después cancelan el renglón: la última cancelación no se descuenta.
--
-- Fix: triggers diferidos (corren al COMMIT) que dejan total_amount igual a
-- fn_order_canonical_total cuando cambian los renglones que cuentan, y al
-- cerrar el pedido. No toca las funciones existentes ni stock.
--
-- Rollback: 436_ROLLBACK_order_total_sync_on_items.sql
-- Tests: 436_order_total_sync_on_items_tests.sql

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_order_sync_total(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_notes text;
  v_stored numeric;
  v_total numeric;
BEGIN
  -- Primero el lock: el cálculo (sentencia siguiente) ya ve lo que haya
  -- commiteado otra transacción sobre el mismo pedido.
  SELECT o.notes, o.total_amount
  INTO v_notes, v_stored
  FROM public.orders o
  WHERE o.id = p_order_id
    AND lower(trim(coalesce(o.status, ''))) IN ('active', 'closing_soon', 'closed', 'sent')
  FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_total := public.fn_order_canonical_total(p_order_id, v_notes);

  IF v_total IS DISTINCT FROM v_stored THEN
    UPDATE public.orders
    SET total_amount = v_total,
        updated_at = now()
    WHERE id = p_order_id;
  END IF;
END;
$function$;

COMMENT ON FUNCTION public.fn_order_sync_total(uuid) IS
  'canonical:436 — deja orders.total_amount igual a fn_order_canonical_total.';

CREATE OR REPLACE FUNCTION public.trg_order_items_sync_order_total()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.fn_order_sync_total(OLD.order_id);
  ELSE
    PERFORM public.fn_order_sync_total(NEW.order_id);
    IF TG_OP = 'UPDATE' THEN
      IF OLD.order_id IS DISTINCT FROM NEW.order_id THEN
        PERFORM public.fn_order_sync_total(OLD.order_id);
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_orders_sync_total_on_close()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  PERFORM public.fn_order_sync_total(NEW.id);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_order_sync_total(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_order_items_sync_order_total() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_orders_sync_total_on_close() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_order_items_sync_total_ins_del ON public.order_items;
CREATE CONSTRAINT TRIGGER trg_order_items_sync_total_ins_del
  AFTER INSERT OR DELETE ON public.order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_order_items_sync_order_total();

-- Solo cuando cambia algo que mueve el total (reserved -> picked no dispara).
-- El WHEN usa solo funciones built-in: se evalúa con el rol que hace el UPDATE.
DROP TRIGGER IF EXISTS trg_order_items_sync_total_upd ON public.order_items;
CREATE CONSTRAINT TRIGGER trg_order_items_sync_total_upd
  AFTER UPDATE ON public.order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    (lower(trim(coalesce(OLD.status, ''))) NOT IN ('cancelled', 'expired', 'missing'))
      IS DISTINCT FROM
    (lower(trim(coalesce(NEW.status, ''))) NOT IN ('cancelled', 'expired', 'missing'))
    OR OLD.quantity IS DISTINCT FROM NEW.quantity
    OR OLD.price_snapshot IS DISTINCT FROM NEW.price_snapshot
    OR OLD.variant_id IS DISTINCT FROM NEW.variant_id
    OR OLD.order_id IS DISTINCT FROM NEW.order_id
    OR OLD.created_at IS DISTINCT FROM NEW.created_at
  )
  EXECUTE FUNCTION public.trg_order_items_sync_order_total();

DROP TRIGGER IF EXISTS trg_orders_sync_total_on_close ON public.orders;
CREATE CONSTRAINT TRIGGER trg_orders_sync_total_on_close
  AFTER UPDATE OF status ON public.orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'closed')
  EXECUTE FUNCTION public.trg_orders_sync_total_on_close();

COMMIT;
