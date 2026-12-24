-- Apaga la respuesta fija de la 432. Se dejan el kind y la revisión: hay filas históricas y no hacen daño.
begin;
drop trigger if exists trg_wa_responder_pedir on public.wa_webhook_events;
drop function if exists public.fn_wa_responder_pedir();
update public.wa_outbox set status = 'skipped', skip_reason = 'rollback_432', updated_at = now()
where kind = 'reactivacion_respuesta' and status = 'queued';
commit;
