-- =============================================================================
-- inventario_tablas_ml_readonly.sql
-- SOLO LECTURA. Ejecutar en SQL Editor de fyl-core (proyecto dtfznewwvsadkorxwzft).
-- Objetivo: ver cada tabla de talles (size_charts) con su nombre, medidas, productos que la usan
-- y el corrimiento con el que Mercado Libre la publicaría (misma regla que mapFootToSizes:
-- pie = cm - holgura (solo largo_plantilla), talle estándar más cercano, UNA mediana, solo hacia abajo).
-- Con ese corrimiento se asigna el perfil FYL: -2 = A, -1 = B, 0 = C/D.
-- No hace INSERT/UPDATE/DELETE/DDL.
-- Diferencia posible con el motor JS: el redondeo de la mediana en casos de .5 exacto.
-- =============================================================================

with setting as (
  select insole_to_foot_cm as general_allowance from public.meli_settings where id
),
rows_calc as (
  select
    c.id as chart_id,
    r.position,
    r.size_label,
    r.measure_cm,
    case when r.size_label ~ '^\d{1,2}$' then r.size_label::int end as n,
    case
      when r.measure_cm is null then null
      when c.measure_type = 'largo_plantilla'
        then round((r.measure_cm - coalesce(c.foot_allowance_cm, (select general_allowance from setting)))::numeric, 1)
      else r.measure_cm
    end as foot_cm
  from public.size_charts c
  join public.size_chart_rows r on r.size_chart_id = c.id
),
nearest as (
  select
    rc.*,
    s.size as want,
    s.diff
  from rows_calc rc
  left join lateral (
    select f.size, abs(f.foot_cm - rc.foot_cm) as diff
      from public.foot_size_standard f
     where rc.foot_cm is not null
     order by abs(f.foot_cm - rc.foot_cm), f.size
     limit 1
  ) s on true
),
shift_calc as (
  select
    chart_id,
    count(*) as filas,
    count(*) filter (where measure_cm is null) as filas_sin_medida,
    bool_and(n is not null) as talles_numericos,
    max(diff) as max_diff_estandar,
    least(round(percentile_cont(0.5) within group (order by (want - n)))::int, 0) as corrimiento_ml,
    string_agg(size_label || '=' || coalesce(measure_cm::text, '?'), ', ' order by position) as medidas
  from nearest
  group by chart_id
),
per_chart as (
  select
    s.*,
    (
      select string_agg(x.size_label || '>' || (x.n + s.corrimiento_ml)::text, ', ' order by x.position)
        from nearest x
       where x.chart_id = s.chart_id and x.n is not null
    ) as publica_en_ml
  from shift_calc s
)
select
  c.name as tabla,
  c.version,
  c.measure_type,
  coalesce(c.foot_allowance_cm, (select general_allowance from setting)) as holgura_cm,
  (c.archived_at is not null) as archivada,
  (select count(*) from public.products p where p.size_chart_id = c.id) as productos,
  pc.filas,
  pc.filas_sin_medida,
  (pc.filas > 0 and pc.filas_sin_medida = 0) as completa,
  pc.medidas,
  case
    when not coalesce(pc.talles_numericos, false) then 'no publicable: talle no numérico'
    when pc.filas_sin_medida > 0 then 'incompleta'
    when pc.max_diff_estandar > 0.4 then 'no publicable: medida fuera de referencia'
    else pc.corrimiento_ml::text
  end as corrimiento_ml,
  case
    when pc.filas_sin_medida > 0 or not coalesce(pc.talles_numericos, false) then null
    when pc.corrimiento_ml = -2 then 'A'
    when pc.corrimiento_ml = -1 then 'B'
    else 'C/D'
  end as perfil_que_le_corresponde,
  pc.publica_en_ml
from public.size_charts c
left join per_chart pc on pc.chart_id = c.id
order by (c.archived_at is not null), c.name;
