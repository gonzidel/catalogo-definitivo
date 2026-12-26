-- 431: el botón de baja de las plantillas pasa a decir "No recibir promociones".
-- "No recibir más" se sigue reconociendo: hay mensajes ya entregados con ese botón.
-- Rollback: volver a ejecutar fn_wa_es_pedido_de_baja de la 429.
create or replace function public.fn_wa_es_pedido_de_baja(p_texto text)
returns boolean
language sql
immutable
set search_path = public, pg_catalog
as $$
  select btrim(regexp_replace(
           translate(lower(coalesce(p_texto, '')), 'áéíóúü', 'aeiouu'), '[^a-zñ]+', ' ', 'g'))
         in ('baja', 'stop', 'darme de baja', 'dame de baja', 'denme de baja', 'quiero darme de baja',
             'no recibir promociones', 'no recibir mas promociones', 'no quiero recibir promociones',
             'no quiero recibir mas promociones', 'no quiero mas promociones',
             'no recibir mas', 'no quiero recibir mas', 'no quiero recibir mas mensajes',
             'no quiero mas mensajes', 'no me manden mas mensajes', 'no me mandes mas mensajes',
             'no me envien mas mensajes');
$$;
