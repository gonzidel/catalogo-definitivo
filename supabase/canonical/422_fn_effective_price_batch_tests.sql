-- 422_fn_effective_price_batch_tests.sql
-- Verificación SOLO LECTURA (SELECT) de fn_effective_price_batch. Correr después de
-- aplicar 422. No modifica datos.

-- 1) La función existe, es STABLE, security invoker y tiene los grants esperados.
select
  p.proname,
  p.provolatile as volatility,          -- esperado: s (stable)
  p.prosecdef as security_definer,      -- esperado: false
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,                -- esperado: false
  has_function_privilege('authenticated', p.oid, 'execute') as auth_can_execute,       -- esperado: true
  has_function_privilege('service_role', p.oid, 'execute') as service_can_execute      -- esperado: true
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'fn_effective_price_batch';

-- 2) Coincide con get_effective_price (la autoridad del checkout) en todas las variantes
--    activas. Esperado: 0 filas.
select b.variant_id, b.effective_price as batch_price, public.get_effective_price(b.variant_id) as authority_price
from public.fn_effective_price_batch(
  (select coalesce(array_agg(id), '{}') from (select id from public.product_variants where active is true limit 500) s)
) b
where b.effective_price is distinct from public.get_effective_price(b.variant_id);

-- 3) is_offer coherente: true solo si el precio efectivo difiere del de lista. Esperado: 0 filas.
select variant_id
from public.fn_effective_price_batch(
  (select coalesce(array_agg(id), '{}') from (select id from public.product_variants where active is true limit 500) s)
)
where is_offer <> (effective_price is distinct from list_price);

-- 4) Entradas vacías / nulas no fallan. Esperado: 0 filas y 0 filas.
select * from public.fn_effective_price_batch(null);
select * from public.fn_effective_price_batch('{}'::uuid[]);

-- 5) Zona horaria de la sesión: current_date (usado por get_effective_price y por la vista
--    del catálogo) depende de esto. Si es UTC, una oferta termina a las 21:00 ART de su
--    end_date, no a las 23:59.
select current_setting('TimeZone') as db_timezone, current_date as db_current_date,
       (now() at time zone 'America/Argentina/Buenos_Aires')::date as art_current_date;
