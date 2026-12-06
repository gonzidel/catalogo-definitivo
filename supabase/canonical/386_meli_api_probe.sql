-- 386: Sondeo de la API de Mercado Libre (costos y envío).
-- La Edge Function meli-probe consulta listing_prices, shipping_options/free y
-- special_installments con el token del vendedor y guarda aquí la respuesta cruda,
-- sin tokens. Sirve para ver costos reales antes de construir el calculador de precio.
-- Solo service_role (RLS activo sin políticas).
-- Estado: aplicada a fyl-core el 2026-10-27.

create table if not exists public.meli_api_probe (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  product_id uuid,
  label      text not null,
  request    text not null,
  status     integer,
  body       jsonb
);

comment on table public.meli_api_probe is
  '386: respuestas crudas de la API de ML (sin tokens) para calibrar el calculador de precio. Solo service_role.';

create index if not exists ix_meli_api_probe_created on public.meli_api_probe (created_at desc);

alter table public.meli_api_probe enable row level security;
revoke all on table public.meli_api_probe from anon, authenticated;
