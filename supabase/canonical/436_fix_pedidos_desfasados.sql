-- Corrección de datos posterior a 436 (2026-12-29): pedidos cuyo total guardado
-- quedó desfasado. Cada fila se corrige solo si el total sigue siendo el auditado.
-- trg_orders_total_exclude_missing fuerza el total canónico en la escritura, por
-- lo que el valor anterior no se puede restaurar sin deshabilitar ese trigger.

BEGIN;

UPDATE public.orders o
SET total_amount = v.new_total,
    updated_at = now()
FROM (VALUES
  ('A60622', 1500200, 1452200),
  ('A60692', 155900, 136000),
  ('A60646', 43300, 36000),
  ('A60487', 55000, 21000)
) AS v(order_number, old_total, new_total)
WHERE o.order_number = v.order_number
  AND o.total_amount = v.old_total
RETURNING o.order_number, o.status, o.total_amount;

COMMIT;
