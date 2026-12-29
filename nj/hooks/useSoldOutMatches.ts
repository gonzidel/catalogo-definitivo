"use client";

import useSWR from "swr";
import type { GroupedProduct } from "@/types/catalog";

/** Si tarda más que esto, se muestra la búsqueda como siempre. */
const TIMEOUT_MS = 4000;

async function fetchSoldOut(url: string): Promise<GroupedProduct[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return [];
    const json = (await res.json()) as { products?: GroupedProduct[] };
    return json.products ?? [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

const NONE: GroupedProduct[] = [];

export function useSoldOutMatches(
  term: string,
  enabled: boolean
): { soldOut: GroupedProduct[]; isPending: boolean } {
  const q = term.trim().toLowerCase();
  const { data } = useSWR(
    enabled && q.length >= 2 ? `/api/search/sin-stock?q=${encodeURIComponent(q)}` : null,
    fetchSoldOut,
    { revalidateOnFocus: false, dedupingInterval: 60_000 }
  );
  return { soldOut: (enabled && data) || NONE, isPending: enabled && data === undefined };
}
