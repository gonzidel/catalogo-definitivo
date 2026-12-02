-- 414_guard_cierre_sin_productos_y_retiro_tests.sql
-- Solo lectura. Correr DESPUÉS de aplicar 414 (con aprobación). Todas las columnas deben dar true.

SELECT
  obj_description('public.rpc_close_order(uuid,text)'::regprocedure, 'pg_proc') LIKE 'canonical:414%'
    AS close_order_comment_414,
  position('No se puede cerrar un pedido sin productos'
           in pg_get_functiondef('public.rpc_close_order(uuid,text)'::regprocedure)) > 0
    AS close_order_exige_picked,
  position('El pedido no tiene productos para enviar'
           in pg_get_functiondef('public.rpc_customer_request_close(uuid)'::regprocedure)) > 0
    AS request_close_exige_productos,
  position('kanban_scope'
           in pg_get_functiondef('public.rpc_customer_request_close(uuid)'::regprocedure)) > 0
    AS request_close_mira_retiro,
  position('empty_total'
           in pg_get_functiondef('public.rpc_enqueue_customer_closed_notifications(uuid)'::regprocedure)) > 0
    AS enqueue_salta_total_cero,
  position('retiro_board'
           in pg_get_functiondef('public.rpc_enqueue_customer_closed_notifications(uuid)'::regprocedure)) > 0
    AS enqueue_salta_retiro,
  -- Los GRANT no deben cambiar: anon sin EXECUTE (371)
  NOT has_function_privilege('anon', 'public.rpc_close_order(uuid,text)', 'EXECUTE')
    AS close_order_sin_anon,
  NOT has_function_privilege('anon', 'public.rpc_customer_request_close(uuid)', 'EXECUTE')
    AS request_close_sin_anon,
  NOT has_function_privilege('anon', 'public.rpc_enqueue_customer_closed_notifications(uuid)', 'EXECUTE')
    AS enqueue_sin_anon;
