import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { FreshPriceByVariant } from "@/lib/cart/cart-price-changes";

/** Mismo tope que `fn_sellable_stock_batch` / `fn_effective_price_batch`. */
export const EFFECTIVE_PRICE_BATCH_MAX = 500;

type EffectivePriceRow = {
  variant_id: string;
  list_price: number | string | null;
  effective_price: number | string | null;
  is_offer: boolean | null;
};

function uniqueVariantIds(variantIds: readonly string[]): string[] {
  return [
    ...new Set(variantIds.map((id) => String(id ?? "").trim()).filter(Boolean)),
  ].sort();
}

function chunkIds(ids: string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

export function effectivePricesSwrKey(variantIds: readonly string[]): string[] | null {
  const ids = uniqueVariantIds(variantIds);
  if (ids.length === 0) return null;
  return ["effective-prices", ...ids];
}

/**
 * Precios vigentes por variante vía `fn_effective_price_batch` (envoltorio de
 * `get_effective_price`, la autoridad que usa el checkout). Lanza si la consulta falla:
 * el llamador decide si bloquea (checkout) o ignora (aviso al entrar).
 * Una variante ausente en la respuesta (inactiva) simplemente no está en el Map.
 */
export async function fetchEffectivePricesOrThrow(
  variantIds: readonly string[],
  supabase: SupabaseClient = getSupabaseBrowserClient()
): Promise<FreshPriceByVariant> {
  const ids = uniqueVariantIds(variantIds);
  const byVariant: FreshPriceByVariant = new Map();
  if (ids.length === 0) return byVariant;

  for (const chunk of chunkIds(ids, EFFECTIVE_PRICE_BATCH_MAX)) {
    const { data, error } = await supabase.rpc("fn_effective_price_batch", {
      p_variant_ids: chunk,
    });
    if (error) {
      throw new Error(error.message || "No pudimos verificar los precios");
    }
    for (const raw of (data ?? []) as EffectivePriceRow[]) {
      const variantId = String(raw.variant_id ?? "").trim();
      const effective = Number(raw.effective_price);
      if (!variantId || !Number.isFinite(effective) || effective <= 0) continue;
      byVariant.set(variantId, {
        list_price: Number(raw.list_price ?? 0),
        effective_price: effective,
        is_offer: raw.is_offer === true,
      });
    }
  }

  return byVariant;
}
