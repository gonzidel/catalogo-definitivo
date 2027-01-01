-- Rollback de 435. Borra la lista del piloto: exportarla antes si ya se envió algo y falta medir.
begin;
select cron.unschedule('wa-piloto-enqueue') where exists (select 1 from cron.job where jobname = 'wa-piloto-enqueue');
update public.wa_outbox set status = 'skipped', skip_reason = 'rollback_435'
 where kind = 'reactivacion_piloto' and status = 'queued';
do $$
begin
  execute replace(pg_get_functiondef('public.fn_wa_reactivacion_revisar(uuid)'::regprocedure),
    ' when v_row.kind = ''reactivacion_piloto'' then v_cfg.piloto_modo', '');
end $$;
drop function if exists public.rpc_wa_cron_enqueue_piloto();
drop function if exists public.fn_wa_piloto_armar(date);
drop function if exists public.fn_wa_piloto_candidatas();
drop table if exists public.wa_piloto_reactivacion;
alter table public.wa_reactivacion_settings drop column if exists piloto_modo;
commit;
