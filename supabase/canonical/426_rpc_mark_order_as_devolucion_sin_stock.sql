-- 426_rpc_mark_order_as_devolucion_sin_stock.sql
--
-- Devolución de conciliación COD sin reingresar stock.
-- rpc_mark_order_as_devolucion (161/172) sigue devolviendo stock: pedidos enviados
-- no cambia. Esta firma solo pasa el pedido a status 'devolución'.
--
-- Sent → devolución no dispara reingreso físico (eso está en el cuerpo de 161),
-- no libera reserved_qty otra vez (el trigger exige que el estado anterior no sea
-- sent/devolución) y no vuelve a cargar daily_sales (register_envio_to_daily_sales
-- solo actúa con status = 'sent'). El estado devolución sigue siendo irreversible
-- por prevent_devolucion_status_change.

create or replace function public.rpc_mark_order_as_devolucion_sin_stock(
  p_order_id uuid,
  p_operation_id uuid,
  p_request jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_operation_request jsonb;
  v_prev_result jsonb;
  v_result jsonb;
  v_order_number text;
  v_err_msg text;
  v_err_state text;
  v_err_detail text;
  v_err_hint text;
begin
  if p_order_id is null then
    raise exception 'rpc_mark_order_as_devolucion_sin_stock: p_order_id es obligatorio'
      using errcode = '22023';
  end if;

  if p_operation_id is null then
    raise exception 'rpc_mark_order_as_devolucion_sin_stock: p_operation_id es obligatorio'
      using errcode = '22023';
  end if;

  v_operation_request := coalesce(p_request, '{}'::jsonb)
    || jsonb_build_object('order_id', p_order_id, 'restore_stock', false);

  v_prev_result := public.rpc_operations_begin(
    p_operation_id => p_operation_id,
    p_operation_kind => 'mark_order_as_devolucion_sin_stock',
    p_request => v_operation_request,
    p_target_type => 'order',
    p_target_id => p_order_id::text
  );

  if v_prev_result is not null then
    return coalesce(v_prev_result, '{}'::jsonb) || jsonb_build_object('idempotent_replay', true);
  end if;

  begin
    if not exists (
      select 1 from public.admins
      where user_id = auth.uid()
    ) then
      raise exception 'Solo administradores pueden marcar pedidos como devolución';
    end if;

    select o.order_number
      into v_order_number
    from public.orders o
    where o.id = p_order_id
      and o.status in ('sent', 'closed')
    for update;

    if not found then
      if exists (
        select 1 from public.orders
        where id = p_order_id
          and status = 'devolución'
      ) then
        raise exception 'El pedido ya está marcado como devolución';
      end if;
      raise exception 'El pedido no existe o no está en un estado válido para devolución (debe estar en estado sent o closed)';
    end if;

    update public.orders
    set status = 'devolución',
        updated_at = now()
    where id = p_order_id
      and status in ('sent', 'closed');

    if not found then
      raise exception 'No se pudo marcar el pedido como devolución. El pedido podría haber cambiado de estado durante el procesamiento.';
    end if;

    v_result := jsonb_build_object(
      'ok', true,
      'order_id', p_order_id,
      'order_number', v_order_number,
      'status', 'devolución',
      'restore_stock', false
    );

    v_result := v_result || jsonb_build_object('idempotent_replay', false);
    return public.rpc_operations_complete(p_operation_id, v_result);
  exception
    when others then
      get stacked diagnostics
        v_err_msg = message_text,
        v_err_state = returned_sqlstate,
        v_err_detail = pg_exception_detail,
        v_err_hint = pg_exception_hint;

      begin
        perform public.rpc_operations_fail(
          p_operation_id,
          jsonb_build_object(
            'message', v_err_msg,
            'sqlstate', v_err_state,
            'detail', v_err_detail,
            'hint', v_err_hint
          )
        );
      exception
        when others then
          null;
      end;

      raise;
  end;
end;
$$;

comment on function public.rpc_mark_order_as_devolucion_sin_stock(uuid, uuid, jsonb) is
  'Marca un pedido sent/closed como devolución sin reingresar stock. No reemplaza rpc_mark_order_as_devolucion.';

revoke all on function public.rpc_mark_order_as_devolucion_sin_stock(uuid, uuid, jsonb)
  from public, anon;
grant execute on function public.rpc_mark_order_as_devolucion_sin_stock(uuid, uuid, jsonb)
  to authenticated, service_role;

select pg_notify('pgrst', 'reload schema');
