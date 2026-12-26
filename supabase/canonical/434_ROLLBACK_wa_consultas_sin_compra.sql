-- Rollback de 434. Lo ya enviado queda en wa_outbox (por eso el tipo sigue permitido en el check).
begin;
select cron.unschedule('wa-consultas-enqueue') where exists (select 1 from cron.job where jobname = 'wa-consultas-enqueue');
update public.wa_outbox set status = 'skipped', skip_reason = 'rollback_434'
 where kind = 'reactivacion_consulta' and status = 'queued';
do $$
begin
  execute replace(pg_get_functiondef('public.fn_wa_reactivacion_revisar(uuid)'::regprocedure),
    'if (case when v_row.kind = ''reactivacion_consulta'' then v_cfg.consultas_modo else v_cfg.modo end) is distinct from ''live'' then',
    'if v_cfg.modo is distinct from ''live'' then');
end $$;
drop function if exists public.rpc_wa_cron_enqueue_consultas();
drop function if exists public.fn_wa_consultas_candidatas();
alter table public.wa_reactivacion_settings
  drop column if exists consultas_modo, drop column if exists consultas_dias_min,
  drop column if exists consultas_dias_max, drop column if exists consultas_tope_diario,
  drop column if exists plantilla_consultas;
commit;
