"use client";

import useSWR from "swr";
import type { FreshPriceByVariant } from "@/lib/cart/cart-price-changes";
import {
  effectivePricesSwrKey,
  fetchEffectivePricesOrThrow,
} from "@/lib/cart/effective-prices";

const EFFECTIVE_PRICES_SWR_OPTIONS = {
  revalidateOnFocus: true,
  revalidateOnReconnect: true,
  dedupingInterval: 8_000,
} as const;

/**
 * Precios vigentes de las variantes del carrito. Revalida al volver a la pestaña,
 * así una oferta que termina con el carrito abierto se detecta sin recargar.
 */
export function useEffectivePrices(variantIds: readonly string[]) {
  const key = effectivePricesSwrKey(variantIds);
  const { data, error, isValidating, mutate } = useSWR(
    key,
    (swrKey: string[]) => fetchEffectivePricesOrThrow(swrKey.slice(1)),
    EFFECTIVE_PRICES_SWR_OPTIONS
  );

  return {
    byVariant: (data ?? null) as FreshPriceByVariant | null,
    queryFailed: Boolean(error),
    isValidating,
    revalidate: mutate,
  };
}
