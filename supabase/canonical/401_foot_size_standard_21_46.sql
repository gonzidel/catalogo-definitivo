-- 401: La referencia de pie por talle cubre del 21 al 46.
-- Los talles 34 a 41 (mujer) ya venían de guías de marcas argentinas (migración 400). Los demás se completan por
-- extrapolación lineal desde el 36 = 23,5 cm con 0,667 cm por talle (punto París, 6,67 mm): son APROXIMADOS, no de una
-- fuente, y quedan marcados en la columna note. Los talles chicos (21 a 33) son de niños. Editable.
-- El talle de una fila de la tabla de talles de un producto nunca se cambia: esta referencia solo sirve para mostrar
-- a qué talle estándar equivale el pie calculado.
-- Estado: aplicada a fyl-core el 2026-10-28.

insert into public.foot_size_standard (size, foot_cm, note)
select s, round((23.5 + (s - 36) * 0.6667)::numeric, 1), 'extrapolado: 36 = 23,5 cm, 0,667 cm por talle'
  from generate_series(21, 46) as s
 where s not in (select size from public.foot_size_standard)
on conflict (size) do nothing;
