-- 2026-12-02 | Data-fix A59569 (Danna Duarte, cliente 5211) | APROBADO por el usuario (sin reingreso de stock)
-- Lo ejecuta una persona en el SQL Editor de fyl-core: el agente no tiene conexión directa a Postgres.
--
-- Situación (auditada en fyl-core, solo lectura):
--   orders.id = 1a576175-33c4-4e15-a402-5a42303a9b21, order_number A59569, status closed, total 0,
--   4 order_items TODOS cancelled (cancelled_from_status = picked) y con order_item_stock_sources
--   qty 1 cada uno en Almacén General (bec14f04-...).
--   Es un pedido cerrado y vacío que bloquea crear uno nuevo para la clienta.
--
-- DECISIÓN (usuario, 2026-12-02): esos pares se vendieron por otro lado SIN registrarse en el sistema.
--   El descuento del pedido es el único registrado, así que NO se devuelve stock: devolverlo crearía
--   4 pares fantasma. (Si en cambio la otra venta sí se hubiera registrado, habría que usar `true`.)
--
-- Qué hace (una sola transacción; si algo no coincide, aborta y no cambia nada):
--   1) Guardas: el pedido sigue siendo A59569, de Danna, closed y con exactamente 4 ítems cancelled.
--   2) Toma una foto del stock de los 4 talles en Almacén General.
--   3) Actúa como admin (gonzidel@gmail.com, super_admin) para que auth.uid() funcione y llama, ítem por
--      ítem, a la MISMA función que usa el ✓ de Cancelados: rpc_remove_order_item_restore_stock(item, false).
--      Con false NO modifica variant_size_warehouse_stock; registra stock_history ('quitado_sin_reingreso',
--      antes = después), baja reserved_qty y, al quedar vacío, borra el pedido dejando fila en
--      order_empty_deletion_audit.
--   4) Verifica: pedido inexistente, stock SIN cambios en los 4 talles, 0 ítems huérfanos.
--
-- Efectos colaterales por FK ON DELETE CASCADE: se borran sus 3 avisos de admin_order_message_notifications
-- (customer_closed_cod, ya copiados/descartados) y las 4 filas de order_items.
-- NO toca: customers, carts (el carrito open de la clienta queda vacío), otros pedidos ni stock.
--
-- Riesgo: BAJO (misma ruta que el botón ✓ + borrado de pedido vacío ya usado en producción).
-- Rollback: la transacción aborta sola si falla. Después de COMMIT no hay "deshacer" automático; se
--   reconstruiría con otro pedido manual (el stock no se modifica, así que no hay nada que revertir ahí).
-- Verificación posterior (solo lectura):
--   select id from orders where order_number = 'A59569';                           -- 0 filas
--   select * from order_empty_deletion_audit where order_number = 'A59569';        -- 1 fila
--   select * from stock_history where notes like '%order_item=%' and created_at > now() - interval '1 hour';
--     -- 4 filas 'quitado_sin_reingreso'

BEGIN;

CREATE TEMP TABLE _fix_stock_before ON COMMIT DROP AS
SELECT v.variant_id, v.size, s.stock_qty AS qty_before
FROM (VALUES
  ('4db181db-3b76-432e-b61a-50162e0bf96c'::uuid, '38'),
  ('2f65f0ba-baf2-4dec-ac95-58183bfa8a0a'::uuid, '37'),
  ('2f65f0ba-baf2-4dec-ac95-58183bfa8a0a'::uuid, '39'),
  ('cb1401dc-7b6c-4dff-9c97-d47d8a2e992a'::uuid, '40')
) AS v(variant_id, size)
JOIN public.variant_size_warehouse_stock s
  ON s.variant_id = v.variant_id
 AND s.size = v.size
 AND s.warehouse_id = 'bec14f04-8b4a-4c99-97c6-36d6feef6bb0';

DO $fix$
DECLARE
  c_order constant uuid := '1a576175-33c4-4e15-a402-5a42303a9b21';
  v_order public.orders%ROWTYPE;
  v_total int;
  v_not_cancelled int;
  v_snapshot int;
  v_ids uuid[];
  v_id uuid;
  v_res json;
BEGIN
  -- 1) Guardas
  SELECT * INTO v_order FROM public.orders WHERE id = c_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Abortado: el pedido A59569 ya no existe';
  END IF;
  IF v_order.order_number IS DISTINCT FROM 'A59569'
     OR v_order.customer_id IS DISTINCT FROM '9b433447-e3b7-4ad8-b38a-5e74328f18e9'::uuid
     OR lower(v_order.status) IS DISTINCT FROM 'closed' THEN
    RAISE EXCEPTION 'Abortado: el pedido cambió (numero=%, status=%)', v_order.order_number, v_order.status;
  END IF;

  SELECT count(*), count(*) FILTER (WHERE lower(status) <> 'cancelled'), array_agg(id ORDER BY id)
    INTO v_total, v_not_cancelled, v_ids
  FROM public.order_items WHERE order_id = c_order;
  IF v_total <> 4 OR v_not_cancelled <> 0 THEN
    RAISE EXCEPTION 'Abortado: se esperaban 4 ítems cancelados y hay % ítems (% no cancelados)', v_total, v_not_cancelled;
  END IF;

  SELECT count(*) INTO v_snapshot FROM _fix_stock_before;
  IF v_snapshot <> 4 THEN
    RAISE EXCEPTION 'Abortado: no se encontraron los 4 talles en Almacén General (%)', v_snapshot;
  END IF;

  -- 2) Actuar como admin para que auth.uid() devuelva un admin dentro de las RPC
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"771a9a9c-e703-4443-819f-05b0eab736be","role":"authenticated"}',
    true
  );
  IF NOT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Abortado: auth.uid() no resolvió a un admin';
  END IF;

  -- 3) Misma ruta que el ✓ de Cancelados, ítem por ítem, SIN reingresar stock
  --    (el último ítem borra el pedido vacío)
  FOREACH v_id IN ARRAY v_ids LOOP
    v_res := public.rpc_remove_order_item_restore_stock(v_id, false);
    IF v_res IS NULL OR (v_res->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Abortado: la RPC no devolvió ok para el ítem % (%)', v_id, v_res;
    END IF;
    IF coalesce((v_res->>'restored_stock')::boolean, false) THEN
      RAISE EXCEPTION 'Abortado: la RPC reingresó stock para el ítem % y no debía (%)', v_id, v_res;
    END IF;
  END LOOP;

  -- 4) Verificaciones
  IF EXISTS (SELECT 1 FROM public.orders WHERE id = c_order) THEN
    RAISE EXCEPTION 'Abortado: el pedido A59569 sigue existiendo tras quitar los ítems';
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_items WHERE order_id = c_order) THEN
    RAISE EXCEPTION 'Abortado: quedaron ítems huérfanos';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM _fix_stock_before b
    JOIN public.variant_size_warehouse_stock s
      ON s.variant_id = b.variant_id AND s.size = b.size
     AND s.warehouse_id = 'bec14f04-8b4a-4c99-97c6-36d6feef6bb0'
    WHERE s.stock_qty IS DISTINCT FROM b.qty_before
  ) THEN
    RAISE EXCEPTION 'Abortado: el stock cambió en algún talle (¿venta simultánea?). Reintentar.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.order_empty_deletion_audit WHERE order_number = 'A59569') THEN
    RAISE EXCEPTION 'Abortado: falta la fila de auditoría de borrado';
  END IF;
END
$fix$;

COMMIT;
