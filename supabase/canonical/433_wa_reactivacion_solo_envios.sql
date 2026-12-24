-- 433: las campañas de reactivación son para revivir envíos (decisión del dueño, 24/12/2026).
-- Gran Resistencia no recibe envíos: queda afuera con motivo 'zona_local'. Manda la ciudad de la ficha (misma regla
-- que crm_segmentos_clientes); si está vacía, la característica 362.
-- Rollback: quitar de fn_wa_reactivacion_candidatas la condición marcada con 433.
do $$
declare
  v_def   text := pg_get_functiondef('public.fn_wa_reactivacion_candidatas()'::regprocedure);
  v_viejo text := 'when exists (select 1 from public.wa_bajas b where b.phone_e164 = a.phone and b.activa) then ''baja''';
  v_nuevo text := v_viejo || $n$
      when exists (select 1 from public.customers k where k.id = a.customer_id /* 433 */
                   and case when btrim(coalesce(k.city, '')) = '' then a.phone like '+549362%'
                            else lower(k.city) ~ '^\s*(resistencia|barranqueras|puerto vilelas|fontana)\s*$' end)
        then 'zona_local'$n$;
begin
  if position('/* 433 */' in v_def) > 0 then
    return;
  end if;
  if (length(v_def) - length(replace(v_def, v_viejo, ''))) <> length(v_viejo) then
    raise exception '433: fn_wa_reactivacion_candidatas cambió; revisar a mano';
  end if;
  execute replace(v_def, v_viejo, v_nuevo);
end $$;
