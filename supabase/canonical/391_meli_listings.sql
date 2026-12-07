-- 391: Ítems de Mercado Libre. Un ítem = un color x un talle (User Products).
--
-- Cumple dos funciones, igual que meli_size_charts (389):
--   1) cola de publicaciones APROBADAS (status = 'pending'): la Edge Function meli-publish solo publica lo que
--      figure acá, nunca lo que reciba por parámetro. No hay endpoint público que publique a pedido.
--   2) mapeo posterior FyL <-> ML (ml_item_id, user_product_id, SKU): lo usan la sincronización de stock/estado
--      y la lectura de órdenes (el SKU llega en order_items[].item.seller_sku).
-- Solo service_role. Estado: aplicada a fyl-core el 2026-10-27.

CREATE TABLE IF NOT EXISTS public.meli_listings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id          uuid NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
  size                text NOT NULL CHECK (char_length(size) BETWEEN 1 AND 12),
  sku                 text NOT NULL CHECK (char_length(btrim(sku)) > 0),
  price               numeric(12, 2) NOT NULL CHECK (price >= 1000),
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'error', 'closed')),
  ml_item_id          text UNIQUE,
  ml_user_product_id  text,
  ml_title            text,
  ml_permalink        text,
  ml_status           text,
  ml_response         jsonb,
  error               text,
  paused_by_sync      boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  published_at        timestamptz,
  UNIQUE (variant_id, size)
);

COMMENT ON TABLE public.meli_listings IS
  '391: ítems de Mercado Libre (color x talle). pending = publicación aprobada por SQL; published = existe en ML (ml_item_id). paused_by_sync = lo pausó el job, que puede reactivarlo.';

CREATE INDEX IF NOT EXISTS ix_meli_listings_status ON public.meli_listings (status);

ALTER TABLE public.meli_listings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meli_listings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.meli_listings TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'meli_listings_set_updated_at') THEN
    CREATE TRIGGER meli_listings_set_updated_at
      BEFORE UPDATE ON public.meli_listings
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;
