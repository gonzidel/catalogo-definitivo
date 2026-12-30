-- Rollback 438. Antes, volver NJ a una versión que no llame a rpc_admin_dismantle_order.
-- NO borra order_dismantle_reasons (son datos del equipo) ni el feriado 1/1/2027 ni los plazos corridos.
BEGIN;
CREATE FUNCTION pg_temp.reemplazar(p_fn regprocedure, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old) <> 1 THEN
    RAISE EXCEPTION 'Rollback 438: % no tiene la condición esperada. No se aplicó nada.', p_fn;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END $$;
SELECT pg_temp.reemplazar('public.rpc_close_order(uuid,text)',
  'IF now() >= public.fn_order_close_limit_at(p_order_id) THEN',
  'IF v_dismantle_at IS NOT NULL AND now() >= v_dismantle_at THEN');
SELECT pg_temp.reemplazar('public.rpc_customer_request_close(uuid)',
  'IF now() >= public.fn_order_close_limit_at(p_order_id) THEN',
  'IF v_order.dismantle_at IS NOT NULL AND now() >= v_order.dismantle_at THEN');
SELECT pg_temp.reemplazar('public.rpc_orders_daily_maintenance()',
  $q$now() >= public.fn_order_close_limit_at(o.id))$q$,
  $q$now() >= o.dismantle_at + interval '24 hours')$q$);
DROP FUNCTION public.rpc_admin_dismantle_order(uuid, text, text);
DROP FUNCTION public.fn_order_close_limit_at(uuid);
DROP FUNCTION public.fn_order_grace_notice_day(date);
NOTIFY pgrst, 'reload schema';
COMMIT;
