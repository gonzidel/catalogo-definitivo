-- 402: Holgura por tabla de talles y mapa de talles de ML.
--
-- NEGOCIO CONFIRMADO 2026-10-28: el talle de cada ítem en Mercado Libre es el que corresponde al PIE calculado
-- (medida del calzado menos holgura -> talle estándar argentino más cercano, tabla foot_size_standard), no el número
-- marcado en el calzado: un 36 cuya plantilla da un pie de 23 cm se publica como 35. El editor de tablas avisa cuando
-- el número marcado y el equivalente no coinciden.
--   * size_charts.foot_allowance_cm: holgura propia de la tabla (NULL = la general de meli_settings.insole_to_foot_cm,
--     1 cm). Cada modelo puede necesitar la suya (sandalia con taco ~0,5 a 1 cm; zapatilla ~1 a 1,5 cm).
--     Cambiarla sube la versión de la tabla (la guía de ML ya creada queda vieja y se crea una nueva).
--   * meli_size_charts.size_map / foot_rows / allowance_cm: lo que se mandó a ML al crear la guía (talle marcado -> talle
--     de ML; filas talle de ML + pie) y la holgura usada. El publicador los usa para el atributo SIZE y la descripción.
-- La venta se descuenta por el talle MARCADO (meli_listings.size), no por el de ML.
-- Estado: aplicada a fyl-core el 2026-10-28.

alter table public.size_charts
  add column if not exists foot_allowance_cm numeric(3,1)
  check (foot_allowance_cm is null or (foot_allowance_cm >= 0 and foot_allowance_cm <= 3));
comment on column public.size_charts.foot_allowance_cm is
  '402: holgura (cm) entre pie y plantilla para esta tabla; NULL = general (meli_settings.insole_to_foot_cm).';

alter table public.meli_size_charts
  add column if not exists size_map     jsonb,
  add column if not exists foot_rows    jsonb,
  add column if not exists allowance_cm numeric(3,1);

create or replace function public.rpc_admin_set_size_chart_allowance(
  p_id uuid, p_expected_version integer, p_allowance numeric
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
declare
  v_uid uuid := auth.uid();
  v_cur integer;
  v_old numeric;
  v_new integer;
begin
  perform public.fn_size_chart_assert_permission('edit');
  if p_allowance is not null and (p_allowance < 0 or p_allowance > 3) then
    raise exception 'SIZE_CHART_INVALID: la holgura debe estar entre 0 y 3 cm.' using errcode = '22023';
  end if;
  select c.version, c.foot_allowance_cm into v_cur, v_old
    from public.size_charts c where c.id = p_id for no key update;
  if not found then
    raise exception 'SIZE_CHART_NOT_FOUND: la tabla de talles no existe.' using errcode = 'P0001';
  end if;
  if p_expected_version is null or v_cur <> p_expected_version then
    raise exception 'SIZE_CHART_VERSION_CONFLICT: otra persona modificó esta tabla. Recargala antes de guardar.'
      using errcode = 'P0001';
  end if;
  if v_old is not distinct from round(p_allowance, 1) then
    return jsonb_build_object('id', p_id, 'version', v_cur, 'changed', false);
  end if;
  update public.size_charts c
     set foot_allowance_cm = round(p_allowance, 1), version = c.version + 1, updated_at = now(), updated_by = v_uid
   where c.id = p_id
  returning c.version into v_new;
  return jsonb_build_object('id', p_id, 'version', v_new, 'changed', true);
end;
$fn$;

revoke all on function public.rpc_admin_set_size_chart_allowance(uuid, integer, numeric) from public, anon;
grant execute on function public.rpc_admin_set_size_chart_allowance(uuid, integer, numeric) to authenticated, service_role;

-- La referencia ahora acepta una tabla para devolver su holgura propia.
drop function if exists public.rpc_admin_foot_reference();
create or replace function public.rpc_admin_foot_reference(p_chart_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $fn$
begin
  if not public.is_admin() then
    raise exception 'FOOT_REFERENCE_FORBIDDEN: solo administradores' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'insole_to_foot_cm', (select insole_to_foot_cm from public.meli_settings where id),
    'chart_allowance_cm', (select foot_allowance_cm from public.size_charts where id = p_chart_id),
    'standard', (select coalesce(jsonb_agg(jsonb_build_object('size', size, 'foot_cm', foot_cm) order by size), '[]'::jsonb)
                   from public.foot_size_standard)
  );
end;
$fn$;

revoke all on function public.rpc_admin_foot_reference(uuid) from public, anon;
grant execute on function public.rpc_admin_foot_reference(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
