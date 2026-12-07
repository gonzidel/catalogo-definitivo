-- 398: La guía de talles de ML es por (tabla, género, marca) Y por dominio de ML.
-- Una misma tabla de talles de FyL puede usarse en Sandalias y Ojotas (dominio SANDALS_AND_CLOGS) y en Stilettos y
-- Plataformas (HEELS_AND_WEDGES): ML exige una guía distinta para cada dominio, así que el dominio entra en la clave
-- única. Las filas existentes (SANDALS_AND_CLOGS) no cambian.
-- Estado: aplicada a fyl-core el 2026-10-28 (en la base la clave nueva tiene un nombre equivalente más largo).

do $$
declare
  v_old text;
begin
  -- Restricción única anterior: (size_chart_id, size_chart_version, gender, brand).
  select c.conname into v_old
    from pg_constraint c
   where c.conrelid = 'public.meli_size_charts'::regclass
     and c.contype = 'u'
     and pg_get_constraintdef(c.oid) = 'UNIQUE (size_chart_id, size_chart_version, gender, brand)';
  if v_old is not null then
    execute format('alter table public.meli_size_charts drop constraint %I', v_old);
  end if;
end $$;

alter table public.meli_size_charts
  add constraint meli_size_charts_domain_uniq
  unique (size_chart_id, size_chart_version, gender, brand, domain_id);
