-- Rollback de 429_wa_reactivacion_y_bajas.sql.
-- CONSERVA wa_bajas con sus filas: son pedidos de clientas y hay que seguir respetándolos.
-- Conserva también las filas de wa_outbox ya enviadas, y por eso deja ampliadas las dos restricciones de esa
-- tabla: con las anteriores, el webhook no podría actualizar el estado de esos mensajes.
-- El wa-dispatch de este cambio puede quedar desplegado: sin filas reactivacion_* se comporta como el anterior.

begin;

do $$
begin
  perform cron.unschedule('wa-reactivacion-enqueue')
  where exists (select 1 from cron.job where jobname = 'wa-reactivacion-enqueue');
end $$;

update public.wa_outbox set status = 'skipped', skip_reason = 'rollback_429'
where kind like 'reactivacion\_%' and status = 'queued';

create or replace function public.rpc_wa_ai_pending_turns(
  p_since timestamptz, p_debounce_seconds integer default 45, p_limit integer default 25)
returns table (customer_phone text, line_phone text, last_event_id text, last_wamid text,
               last_received_at timestamptz, last_type text, proposal_id uuid, attempts integer)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  WITH inb AS (
    SELECT e.event_id,
           e.received_at,
           e.payload->'whatsappInboundMessage'->>'from'  AS cust,
           e.payload->'whatsappInboundMessage'->>'to'    AS line,
           e.payload->'whatsappInboundMessage'->>'wamid' AS wamid,
           e.payload->'whatsappInboundMessage'->>'type'  AS mtype
    FROM public.wa_webhook_events e
    WHERE e.type = 'whatsapp.inbound_message.received'
      AND e.received_at >= p_since
  ),
  last_inb AS (
    SELECT DISTINCT ON (cust) *
    FROM inb
    WHERE cust IS NOT NULL
    ORDER BY cust, received_at DESC
  )
  SELECT li.cust, li.line, li.event_id, li.wamid, li.received_at, li.mtype, p.id, coalesce(p.attempts, 0)
  FROM last_inb li
  LEFT JOIN public.wa_ai_proposals p ON p.trigger_event_id = li.event_id
  WHERE li.received_at <= now() - make_interval(secs => p_debounce_seconds)
    AND (p.id IS NULL
         OR (p.status = 'error' AND p.attempts < 3 AND p.updated_at < now() - interval '2 minutes'))
  ORDER BY li.received_at
  LIMIT greatest(1, least(p_limit, 100));
$$;

do $$
begin
  execute replace(pg_get_functiondef('public.rpc_wa_cron_enqueue_expiry_events()'::regprocedure),
    ' AND kind NOT LIKE ''reactivacion\_%'';', ';');
end $$;

drop function if exists public.rpc_wa_reactivacion_prueba(text, text, text);
drop function if exists public.fn_wa_reactivacion_revisar(uuid);
drop function if exists public.rpc_wa_cron_enqueue_reactivacion();
drop function if exists public.fn_wa_reactivacion_texto(text, text);
drop function if exists public.fn_wa_reactivacion_candidatas();
drop function if exists public.fn_wa_novedades_semana();
drop function if exists public.fn_wa_nombre_pila(text);
drop table if exists public.wa_nombres_pila;
drop table if exists public.wa_reactivacion_settings;
drop index if exists public.idx_wa_outbox_reactivacion_phone;

drop trigger if exists trg_wa_registrar_baja on public.wa_webhook_events;
drop function if exists public.fn_wa_registrar_baja();
drop function if exists public.fn_wa_es_pedido_de_baja(text);

commit;
