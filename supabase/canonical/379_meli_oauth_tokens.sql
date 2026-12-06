-- 379: Conexión OAuth con Mercado Libre (MLA).
-- Tokens del vendedor y foto sanitizada de la cuenta. Solo accede service_role
-- (Edge Functions). RLS activo SIN políticas: anon y authenticated no ven nada.
-- Estado: preparado en el repo; NO aplicado a producción hasta confirmarlo.

create table if not exists public.meli_oauth_tokens (
  seller_id     bigint primary key,
  access_token  text not null,
  refresh_token text not null,
  scope         text,
  expires_at    timestamptz not null,
  refreshed_at  timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.meli_oauth_tokens is
  '379: tokens OAuth de Mercado Libre por vendedor. refresh_token es de un solo uso: guardar siempre el último. Solo service_role.';

alter table public.meli_oauth_tokens enable row level security;
revoke all on table public.meli_oauth_tokens from anon, authenticated;

create table if not exists public.meli_account_snapshot (
  id                   bigserial primary key,
  seller_id            bigint not null,
  captured_at          timestamptz not null default now(),
  users_me             jsonb,
  shipping_preferences jsonb,
  listing_types        jsonb,
  errors               jsonb
);

comment on table public.meli_account_snapshot is
  '379: foto sanitizada de la cuenta de ML tras autorizar (sin documento, email, teléfono ni domicilio completo). Sirve para decidir title vs family_name, modo de envío y tipos de publicación.';

create index if not exists ix_meli_account_snapshot_seller
  on public.meli_account_snapshot (seller_id, captured_at desc);

alter table public.meli_account_snapshot enable row level security;
revoke all on table public.meli_account_snapshot from anon, authenticated;

-- updated_at
do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'meli_oauth_tokens_set_updated_at') then
    create trigger meli_oauth_tokens_set_updated_at
      before update on public.meli_oauth_tokens
      for each row execute function public.set_updated_at();
  end if;
end $$;
