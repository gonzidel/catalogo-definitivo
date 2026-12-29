/**
 * Modelos agotados en el buscador: la clienta busca "R3149", existe, pero ya no
 * queda. Se muestra marcado "Sin stock" en vez de una página vacía.
 *
 * Solo entran modelos que estuvieron publicados y siguen activos, con foto y
 * precio. Un modelo dado de baja, en borrador o sin foto no aparece.
 */
import type { ColorDetail, GroupedProduct } from "@/types/catalog";
import { normalizeText } from "@/lib/search/normalize";
import {
  articleCodeCandidates,
  compactCode,
  findByArticleCode,
  looksLikeArticleCode,
} from "@/lib/search/article-code";
import { cleanQuery, rewriteQuery } from "@/lib/search/base-synonyms";
import { resolveSearchQuery } from "@/lib/search/search-resolver";
import { rankSearchProducts, splitTagField } from "@/lib/search/search-score";
import { extractSizeIntent } from "@/lib/search/size-intent";
import type { SearchDictionary } from "@/lib/search/types";
import { productIsPurchasable } from "@/lib/stock/catalog-availability";

/** Más que esto tapa lo que sí se puede comprar. */
export const SOLD_OUT_MAX = 2;
/** Por palabras ("texanas") solo lo reciente; por código, de cualquier fecha. */
export const SOLD_OUT_WORD_DAYS = 120;
export const SIMILAR_MAX = 12;

export interface SoldOutRow {
  name: string | null;
  description: string | null;
  category: string | null;
  last_published_at: string | null;
  product_variants: Array<{
    color: string | null;
    price: number | string | null;
    active?: boolean | null;
    variant_images: Array<{ url: string | null; position?: number | null }> | null;
  }> | null;
  /** Hay una sola fila por producto: PostgREST la devuelve como objeto, no como lista. */
  product_tags: SoldOutTags | SoldOutTags[] | null;
}

interface SoldOutTags {
  tag1: { name: string } | null;
  tag2: { name: string } | null;
}

/** null = no cumple las condiciones para mostrarse. */
export function soldOutFromRow(row: SoldOutRow): GroupedProduct | null {
  const articulo = String(row.name ?? "").trim();
  if (!articulo) return null;

  const colors: ColorDetail[] = [];
  for (const v of row.product_variants ?? []) {
    if (v.active === false || !(Number(v.price) > 0)) continue;
    const image = [...(v.variant_images ?? [])]
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .find((img) => img.url)?.url;
    const color = String(v.color ?? "").trim();
    if (!image || colors.some((c) => c.color === color)) continue;
    colors.push({
      color,
      hex_color: null,
      ColorDisplayNumber: null,
      talles: [],
      images: [image],
      OfertaActiva: false,
      PrecioOferta: "",
      PromoActiva: "",
      hasStock: false,
    });
  }
  if (colors.length === 0) return null;

  const tags = Array.isArray(row.product_tags) ? row.product_tags[0] : row.product_tags;
  return {
    Articulo: articulo,
    Descripcion: row.description ?? "",
    Precio: null,
    VariantePrincipal: colors[0].images[0],
    Oferta: "",
    FechaIngreso: "",
    FechaPublicacion: row.last_published_at ?? "",
    Categoria: row.category ?? "",
    Filtro1: tags?.tag1?.name ?? "",
    Filtro2: tags?.tag2?.name ?? "",
    Filtro3: "",
    DetallesSimilitud: "",
    OfertaActiva: false,
    PrecioOferta: "",
    PromoActiva: "",
    DetalleColor: colors,
    hasAnyStock: false,
  };
}

/**
 * Patrones para buscar el código en la base sin traer todo:
 * "r3149" también tiene que encontrar "R-3149" y "3149" a "R3149".
 */
export function codeSearchPatterns(raw: string): string[] {
  if (!looksLikeArticleCode(raw)) return [];
  const out: string[] = [];
  for (const candidate of articleCodeCandidates(raw)) {
    if (!/^[a-z0-9ñ]+$/.test(candidate)) continue;
    const pattern = candidate.replace(/([a-zñ])(?=\d)|(\d)(?=[a-zñ])/g, "$1$2%");
    out.push(pattern);
    if (/^\d{3,}$/.test(candidate)) out.push(`%${pattern}`);
  }
  return Array.from(new Set(out)).slice(0, 4);
}

/** Agotados que coinciden con TODAS las palabras, sin adivinar errores de tipeo. */
export function matchSoldOutByWords(
  pool: GroupedProduct[],
  raw: string,
  dict: SearchDictionary
): GroupedProduct[] {
  const q = extractSizeIntent(cleanQuery(raw)).contentTokens.join(" ");
  for (const reading of [q, ...rewriteQuery(q)]) {
    const resolved = resolveSearchQuery(reading, dict);
    if (!resolved.resolvedTokens.some((t) => t.length >= 3)) continue;
    const hits = rankSearchProducts(pool, resolved, dict).filter((h) =>
      h.breakdown.matches.every(
        (m) =>
          m.quality === "exact" ||
          // "dou" → DOUF sí; "301" → 3011 es otro modelo.
          (m.quality === "prefix" && !(m.field === "articulo" && /\d$/.test(m.token)))
      )
    );
    if (hits.length > 0) return hits.map((h) => h.product);
  }
  return [];
}

export function matchSoldOutByCode(pool: GroupedProduct[], raw: string): GroupedProduct[] {
  return findByArticleCode(pool, raw, (p) => p.Articulo);
}

/**
 * ¿Vale la pena preguntar por agotados? No en una búsqueda que ya anduvo:
 * "sandalias" tiene 170 resultados y no necesita mostrar lo que falta.
 */
export function shouldLookupSoldOut(
  raw: string,
  inStock: GroupedProduct[],
  mode: string | null | undefined
): boolean {
  if (normalizeText(raw).length < 2) return false;
  if (inStock.length === 0) return true;
  // "zapatillas talle 45": hay zapatillas, falta el talle. No es un modelo agotado.
  if (mode === "relaxed" && extractSizeIntent(raw).sizes.length === 0) return true;
  if (!looksLikeArticleCode(raw) || !/\d{2}/.test(compactCode(raw))) return false;
  return findByArticleCode(inStock, raw, (p) => p.Articulo).length === 0;
}

function tagSet(...raws: string[]): Set<string> {
  return new Set(raws.flatMap(splitTagField).map(normalizeText).filter(Boolean));
}

/** Tipos que se cargan con nombres distintos pero se reemplazan entre sí. */
const TYPE_FAMILIES = [
  ["texanas", "bota", "borcego"],
  ["saco", "blazer"],
  ["ojota", "crocs"],
  ["estileto", "taco"],
];

export interface SimilarResult {
  products: GroupedProduct[];
  /** false: no hay del mismo tipo, son novedades de la misma categoría. */
  sameType: boolean;
}

/** Del mismo tipo que el agotado (sandalia → sandalia) y con stock. */
export function similarInStock(
  soldOut: GroupedProduct,
  products: GroupedProduct[],
  max = SIMILAR_MAX
): SimilarResult {
  const type = tagSet(soldOut.Filtro1);
  for (const family of TYPE_FAMILIES) {
    if (family.some((t) => type.has(t))) family.forEach((t) => type.add(t));
  }
  const style = tagSet(soldOut.Filtro2);

  const scored = products
    .filter((p) => p.Categoria === soldOut.Categoria && productIsPurchasable(p))
    .map((product) => ({
      product,
      sameType: [...tagSet(product.Filtro1)].some((t) => type.has(t)),
      score: [...tagSet(product.Filtro2, product.Filtro3)].filter((t) => style.has(t)).length,
      date: Date.parse(product.FechaPublicacion || product.FechaIngreso || "") || 0,
    }))
    .sort((a, b) => b.score - a.score || b.date - a.date);

  const close = scored.filter((x) => x.sameType);
  if (close.length > 0) {
    return { products: close.slice(0, max).map((x) => x.product), sameType: true };
  }
  return {
    products: scored
      .sort((a, b) => b.date - a.date)
      .slice(0, max)
      .map((x) => x.product),
    sameType: false,
  };
}
