-- 400: Referencia de pie para el editor de tablas de talles.
--
-- NEGOCIO CONFIRMADO 2026-10-28 (idea del dueño): en el editor de tablas el dueño carga la medida real del calzado de cada
-- talle (plantilla) y el sistema la acomoda al PIE al que corresponde, mostrando el talle estándar equivalente.
--   * foot_size_standard: largo de pie promedio por talle argentino de mujer. APROXIMADO: valor central de guías de marcas
--     argentinas (Panther, Byms, Scarpy, Cespedes, 2026-10-28; avance ~0,67 cm por talle). Ninguna fuente lo enuncia
--     exacto y hay un rango de +-0,3 cm entre fuentes. Editable.
--   * meli_settings.insole_to_foot_cm baja de 1,5 a 1,0 cm: holgura mínima recomendada entre el dedo más largo y la punta
--     (>= 1 cm; sandalias abiertas y tacos 0,5 a 1 cm es estimación sin fuente). Con 1,5 cm el talle 36 (plantilla 24)
--     daba un pie de 22,5, por debajo de toda fuente argentina (23,0 a 23,6).
-- rpc_admin_foot_reference(): solo administradores; devuelve el ajuste y la tabla para mostrarlos en el editor.
-- Estado: aplicada a fyl-core el 2026-10-28.

create table if not exists public.foot_size_standard (
  size    integer primary key check (size between 20 and 50),
  foot_cm numeric(4,1) not null check (foot_cm between 10 and 40),
  note    text
);
comment on table public.foot_size_standard is
  '400: largo de pie promedio por talle argentino (mujer), valor central de guías de marcas argentinas. Aproximado y editable.';
alter table public.foot_size_standard enable row level security;
revoke all on public.foot_size_standard from public, anon, authenticated;
grant all on public.foot_size_standard to service_role;

insert into public.foot_size_standard (size, foot_cm, note) values
  (34, 22.2, 'Scarpy'),
  (35, 22.9, 'mediana de Cespedes, Scarpy, Panther, Byms, Miye, Andrée'),
  (36, 23.5, 'mediana de Cespedes, Scarpy, Panther, Byms, Miye, Andrée'),
  (37, 24.2, 'mediana de Cespedes, Scarpy, Panther, Byms'),
  (38, 24.9, 'mediana de Cespedes, Scarpy, Panther, Byms'),
  (39, 25.5, 'mediana de Cespedes, Scarpy, Panther, Byms'),
  (40, 26.2, 'mediana de Cespedes, Scarpy, Panther, Byms'),
  (41, 26.9, 'Scarpy, Byms')
on conflict (size) do nothing;

update public.meli_settings set insole_to_foot_cm = 1.0, updated_at = now() where id;

create or replace function public.rpc_admin_foot_reference()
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
    'standard', (select coalesce(jsonb_agg(jsonb_build_object('size', size, 'foot_cm', foot_cm) order by size), '[]'::jsonb)
                   from public.foot_size_standard)
  );
end;
$fn$;

revoke all on function public.rpc_admin_foot_reference() from public, anon;
grant execute on function public.rpc_admin_foot_reference() to authenticated, service_role;

notify pgrst, 'reload schema';
