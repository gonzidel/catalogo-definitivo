-- 422b: hotfix orden de evento en rpc_admin_clear_product_fit
-- El INSERT del evento 'cleared' debe ocurrir ANTES del DELETE de la asignación
-- por la FK product_fit_assignment_events.assignment_id → product_fit_assignments.id.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.rpc_admin_clear_product_fit(p_product_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_asg public.product_fit_assignments%ROWTYPE;
BEGIN
  PERFORM public.fn_fit_module_assert_permission('edit');
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'FIT_MODULE_BAD_PAYLOAD: product_id requerido' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_asg FROM public.product_fit_assignments WHERE product_id = p_product_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('cleared', false, 'reason', 'sin_asignacion');
  END IF;

  INSERT INTO public.product_fit_assignment_events (product_id, assignment_id, event_type, payload, actor_id)
  VALUES (
    p_product_id,
    v_asg.id,
    'cleared',
    jsonb_build_object(
      'previous', to_jsonb(v_asg),
      'reason', nullif(btrim(coalesce(p_reason, '')), ''),
      'labels_preserved', true
    ),
    v_uid
  );

  DELETE FROM public.product_fit_assignments WHERE product_id = p_product_id;

  RETURN jsonb_build_object('cleared', true, 'labels_preserved', true);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_admin_clear_product_fit(uuid, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_admin_clear_product_fit(uuid, text) TO authenticated;

COMMIT;
