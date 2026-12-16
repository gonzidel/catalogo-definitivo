-- 427_cod_manual_settlements.sql
--
-- Marca un pedido COD pendiente como ya rendido SIN armar una planilla
-- y SIN contarlo como plata cobrada.
--
-- No cambia orders.status ni el stock. El dashboard y el matching lo
-- excluyen: sale de pendientes y no se puede volver a conciliar.
--
-- Mutación solo por rpc_cod_mark_order_rendido (security definer).
-- authenticated puede leer la tabla si tiene conciliacion-reembolso / view.

create table if not exists public.cod_manual_settlements (
  order_id uuid primary key references public.orders(id) on delete restrict,
  order_number text,
  amount numeric(14,2),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.cod_manual_settlements is
  'Pedidos COD sacados de pendientes a mano. No son una rendición ni plata cobrada.';

alter table public.cod_manual_settlements enable row level security;

drop policy if exists cod_manual_settlements_select on public.cod_manual_settlements;
create policy cod_manual_settlements_select
  on public.cod_manual_settlements
  for select
  to authenticated
  using (public.has_permission(auth.uid(), 'conciliacion-reembolso', 'view'));

revoke all on table public.cod_manual_settlements from public;
revoke all on table public.cod_manual_settlements from anon;
-- Los privilegios por defecto de Supabase otorgan DML a authenticated al crear la tabla.
-- TRUNCATE no pasa por RLS: hay que revocarlo explícito.
revoke insert, update, delete, truncate, references, trigger
  on table public.cod_manual_settlements from authenticated;
grant select on table public.cod_manual_settlements to authenticated;
grant all on table public.cod_manual_settlements to service_role;

create or replace function public.rpc_cod_mark_order_rendido(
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
  v_uid uuid;
  v_operation_request jsonb;
  v_prev_result jsonb;
  v_result jsonb;
  v_order_number text;
  v_amount numeric(14,2);
  v_status text;
  v_payment text;
  v_err_msg text;
  v_err_state text;
  v_err_detail text;
  v_err_hint text;
begin
  if p_order_id is null then
    raise exception 'rpc_cod_mark_order_rendido: p_order_id es obligatorio'
      using errcode = '22023';
  end if;

  if p_operation_id is null then
    raise exception 'rpc_cod_mark_order_rendido: p_operation_id es obligatorio'
      using errcode = '22023';
  end if;

  v_operation_request := coalesce(p_request, '{}'::jsonb)
    || jsonb_build_object('order_id', p_order_id, 'counts_as_collected', false);

  v_prev_result := public.rpc_operations_begin(
    p_operation_id => p_operation_id,
    p_operation_kind => 'mark_order_rendido',
    p_request => v_operation_request,
    p_target_type => 'order',
    p_target_id => p_order_id::text
  );

  if v_prev_result is not null then
    return coalesce(v_prev_result, '{}'::jsonb) || jsonb_build_object('idempotent_replay', true);
  end if;

  begin
    v_uid := auth.uid();
    if v_uid is null or not public.has_permission(v_uid, 'conciliacion-reembolso', 'edit') then
      raise exception 'Sin permiso para marcar un pedido como rendido';
    end if;

    select o.order_number, o.total_amount, o.status, o.payment_method
      into v_order_number, v_amount, v_status, v_payment
    from public.orders o
    where o.id = p_order_id
    for update;

    if not found then
      raise exception 'El pedido no existe';
    end if;

    if v_status is distinct from 'sent' then
      raise exception 'Solo se puede marcar como rendido un pedido enviado';
    end if;

    if v_payment is distinct from 'Contra Reembolso' then
      raise exception 'Este pedido no es contra reembolso';
    end if;

    if exists (
      select 1
      from public.cod_manual_settlements s
      where s.order_id = p_order_id
    ) then
      v_result := jsonb_build_object(
        'ok', true,
        'order_id', p_order_id,
        'order_number', v_order_number,
        'already_settled', true,
        'counts_as_collected', false,
        'idempotent_replay', false
      );
      return public.rpc_operations_complete(p_operation_id, v_result);
    end if;

    if exists (
      select 1
      from public.cod_remittance_rows r
      join public.cod_remittances m on m.id = r.remittance_id
      where r.matched_order_id = p_order_id
        and r.row_status in (
          'pending_analysis',
          'auto_matched',
          'needs_review',
          'approved_pending_confirmation',
          'confirmed_matched',
          'confirmed_with_irregularity'
        )
        and m.status is distinct from 'voided'
    ) then
      raise exception 'Este pedido ya está en una rendición';
    end if;

    insert into public.cod_manual_settlements (
      order_id,
      order_number,
      amount,
      created_by
    ) values (
      p_order_id,
      v_order_number,
      v_amount,
      v_uid
    );

    v_result := jsonb_build_object(
      'ok', true,
      'order_id', p_order_id,
      'order_number', v_order_number,
      'amount', v_amount,
      'already_settled', false,
      'counts_as_collected', false,
      'idempotent_replay', false
    );

    return public.rpc_operations_complete(p_operation_id, v_result);
  exception
    when unique_violation then
      v_result := jsonb_build_object(
        'ok', true,
        'order_id', p_order_id,
        'order_number', v_order_number,
        'already_settled', true,
        'counts_as_collected', false,
        'idempotent_replay', false
      );
      return public.rpc_operations_complete(p_operation_id, v_result);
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

comment on function public.rpc_cod_mark_order_rendido(uuid, uuid, jsonb) is
  'Saca un pedido COD enviado de pendientes sin planilla, sin stock y sin contarlo como plata cobrada.';

revoke all on function public.rpc_cod_mark_order_rendido(uuid, uuid, jsonb)
  from public, anon;
grant execute on function public.rpc_cod_mark_order_rendido(uuid, uuid, jsonb)
  to authenticated, service_role;

select pg_notify('pgrst', 'reload schema');
