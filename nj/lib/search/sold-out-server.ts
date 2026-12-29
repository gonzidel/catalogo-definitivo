import { unstable_cache } from "next/cache";
import { getPublicCatalogClient } from "@/lib/supabase/public-catalog";
import { buildSeedSearchDictionary } from "@/lib/search/seed-data";
import {
  codeSearchPatterns,
  matchSoldOutByCode,
  matchSoldOutByWords,
  soldOutFromRow,
  SOLD_OUT_MAX,
  SOLD_OUT_WORD_DAYS,
  type SoldOutRow,
} from "@/lib/search/sold-out";
import { CATALOG_SOURCE } from "@/lib/utils/catalog";
import type { GroupedProduct } from "@/types/catalog";

const SELECT = `
  name, description, category, last_published_at,
  product_variants!inner ( color, price, active, variant_images!inner ( url, position ) ),
  product_tags ( tag1:tags!product_tags_tag1_id_fkey ( name ), tag2:tags!product_tags_tag2_id_fkey ( name ) )
`;

/** PostgREST corta en 1000 filas; alcanza con holgura para 120 días. */
const PAGE = 300;
const MAX_PAGES = 4;

function baseQuery() {
  // Lectura pública (anon): las variantes inactivas ya vienen filtradas por RLS.
  return getPublicCatalogClient()
    .from("products")
    .select(SELECT)
    .in("status", ["active", "pending_stock"])
    .eq("publication_status", "ya_publicado")
    .eq("product_variants.active", true)
    .gt("product_variants.price", 0);
}

function toProducts(rows: unknown): GroupedProduct[] {
  return ((rows ?? []) as SoldOutRow[])
    .map(soldOutFromRow)
    .filter((p): p is GroupedProduct => p !== null);
}

/** Lo que está en el catálogo público tiene stock: nunca es "Sin stock". */
async function dropInStock(products: GroupedProduct[]): Promise<GroupedProduct[]> {
  if (products.length === 0) return [];
  const { data, error } = await getPublicCatalogClient()
    .from(CATALOG_SOURCE)
    .select("Articulo")
    .in("Articulo", products.map((p) => p.Articulo));
  // Ante la duda no se marca nada como agotado.
  if (error) throw error;
  const live = new Set((data ?? []).map((r) => String(r.Articulo).trim()));
  return products.filter((p) => !live.has(p.Articulo));
}

/** Un color alcanza para la tarjeta: el pool entra en el Data Cache (2 MB). */
function slim(p: GroupedProduct): GroupedProduct {
  return { ...p, DetalleColor: p.DetalleColor.slice(0, 1) };
}

const getRecentPool = unstable_cache(
  async (): Promise<GroupedProduct[]> => {
    const since = new Date(Date.now() - SOLD_OUT_WORD_DAYS * 86_400_000).toISOString();
    const all: GroupedProduct[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const { data, error } = await baseQuery()
        .eq("status", "pending_stock")
        .gte("last_published_at", since)
        .order("last_published_at", { ascending: false })
        .order("name")
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) throw error;
      all.push(...toProducts(data).map(slim));
      if ((data?.length ?? 0) < PAGE) break;
    }
    return all;
  },
  ["search-sold-out-pool-v2"],
  { revalidate: 600, tags: ["catalog-products"] }
);

export async function findSoldOut(raw: string): Promise<GroupedProduct[]> {
  const patterns = codeSearchPatterns(raw);
  if (patterns.length > 0) {
    const { data, error } = await baseQuery()
      .or(patterns.map((p) => `name.ilike.${p}`).join(","))
      .order("last_published_at", { ascending: false })
      .limit(40);
    if (error) throw error;
    const byCode = await dropInStock(matchSoldOutByCode(toProducts(data), raw).slice(0, 10));
    if (byCode.length > 0) return byCode.slice(0, SOLD_OUT_MAX);
  }

  const byWords = matchSoldOutByWords(await getRecentPool(), raw, buildSeedSearchDictionary());
  const available = await dropInStock(byWords.slice(0, 20));
  return available.slice(0, SOLD_OUT_MAX);
}
