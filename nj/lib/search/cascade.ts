/**
 * Búsqueda escalonada:
 * 1) todas las palabras (AND)
 * 2) segunda lectura de la frase ("botas largas" → "bota caña alta")
 * 3) descarta tokens desconocidos del vocabulario del catálogo
 * 4) descarta la palabra menos importante (nunca "hombre" / "niños")
 * 5) sugiere tipo/categoría más cercano
 */
import { normalizeText, tokenizeNormalized } from "@/lib/search/normalize";
import { stemEsToken } from "@/lib/search/stem-es";
import type { GroupedProduct } from "@/types/catalog";
import type { SearchDictionary } from "@/lib/search/types";
import { contentTokens, type ScoredSearchHit } from "@/lib/search/search-score";
import { rewriteQuery } from "@/lib/search/base-synonyms";
import { resolveSearchQuery } from "@/lib/search/search-resolver";

export type CascadeMode = "exact" | "relaxed" | "suggest" | "empty";

export interface CascadeResult {
  hits: ScoredSearchHit[];
  mode: CascadeMode;
  /** Tokens descartados en modo relaxed. */
  dropped: string[];
  /** Sugerencias textuales (tipo / categoría) cuando no hay hits. */
  suggestions: string[];
  /** Query efectiva usada para rankear. */
  effectiveQuery: string;
}

export type RankFn = (
  products: GroupedProduct[],
  query: string,
  dict: SearchDictionary
) => ScoredSearchHit[];

/**
 * Vocabulario del catálogo: tokens de tags + diccionario + stems.
 * Usado para saber qué palabra "no existe" y se puede dropear.
 */
export function buildCatalogVocabulary(
  products: GroupedProduct[],
  dict: SearchDictionary
): Set<string> {
  const vocab = new Set<string>();
  for (const [alias] of dict.byAlias) {
    for (const t of tokenizeNormalized(alias)) {
      vocab.add(t);
      vocab.add(stemEsToken(t));
    }
  }
  for (const p of products) {
    for (const field of [p.Filtro1, p.Filtro2, p.Filtro3, p.Categoria, p.Descripcion]) {
      const n = normalizeText(field ?? "");
      for (const t of tokenizeNormalized(n)) {
        if (t.length < 2) continue;
        vocab.add(t);
        vocab.add(stemEsToken(t));
      }
    }
  }
  return vocab;
}

export function cascadeSearch(
  products: GroupedProduct[],
  rawQuery: string,
  dict: SearchDictionary,
  rank: RankFn,
  vocab?: Set<string>
): CascadeResult {
  const q = rawQuery.trim();
  if (q.length < 2) {
    return { hits: [], mode: "empty", dropped: [], suggestions: [], effectiveQuery: q };
  }

  const level1 = rank(products, q, dict);
  if (level1.length > 0) {
    return {
      hits: level1,
      mode: "exact",
      dropped: [],
      suggestions: [],
      effectiveQuery: q,
    };
  }

  const rewrites = rewriteQuery(q);
  for (const rewritten of rewrites) {
    const hits = rank(products, rewritten, dict);
    if (hits.length > 0) {
      return {
        hits,
        mode: "exact",
        dropped: [],
        suggestions: [],
        effectiveQuery: rewritten,
      };
    }
  }

  const catalogVocab = vocab ?? buildCatalogVocabulary(products, dict);
  // Primero la última lectura; si no alcanza, las palabras tal como las escribió.
  const readings = Array.from(new Set([rewrites[rewrites.length - 1] ?? q, q]));
  for (const reading of readings) {
    const relaxed = relax(products, reading, dict, rank, catalogVocab);
    if (relaxed) return relaxed;
  }

  const tokens = tokenizeNormalized(normalizeText(q));
  const suggestions = suggestFromVocab(tokens, catalogVocab, dict, products);
  return {
    hits: [],
    mode: suggestions.length ? "suggest" : "empty",
    dropped: splitKnown(tokens, catalogVocab, dict).unknown,
    suggestions,
    effectiveQuery: q,
  };
}

/** Solas no dicen qué busca: "2 por 24" no puede terminar en "por". */
const FILLER = new Set([
  "de", "del", "la", "las", "el", "los", "en", "con", "sin", "para", "por", "que", "un", "una",
  "al", "se", "como", "muy", "mas", "talla", "talle", "talles", "numero", "color", "tipo", "pares",
]);

function splitKnown(
  tokens: string[],
  vocab: Set<string>,
  dict: SearchDictionary
): { known: string[]; unknown: string[] } {
  const known: string[] = [];
  const unknown: string[] = [];
  for (const t of tokens) {
    if (t.length < 2) continue;
    const stem = stemEsToken(t);
    const exists =
      vocab.has(t) || vocab.has(stem) || dict.byAlias.has(t) || dict.byAlias.has(stem);
    (exists ? known : unknown).push(t);
  }
  return { known, unknown };
}

function relax(
  products: GroupedProduct[],
  reading: string,
  dict: SearchDictionary,
  rank: RankFn,
  vocab: Set<string>
): CascadeResult | null {
  const { known, unknown } = splitKnown(
    tokenizeNormalized(normalizeText(reading)),
    vocab,
    dict
  );
  if (!known.some((t) => !FILLER.has(t))) return null;

  if (unknown.length > 0) {
    const query = known.join(" ");
    const hits = rank(products, query, dict);
    if (hits.length > 0) {
      return { hits, mode: "relaxed", dropped: unknown, suggestions: [], effectiveQuery: query };
    }
  }

  const partial = dropLeastImportant(products, known, dict, rank);
  if (!partial) return null;
  return {
    hits: partial.hits,
    mode: "relaxed",
    dropped: [...unknown, ...partial.dropped],
    suggestions: [],
    effectiveQuery: partial.query,
  };
}

/** Para quién es: si no hay, no se reemplaza por otra cosa. */
const AUDIENCE = new Set(["hombre", "ninos"]);
/** Más palabras que esto ya no es una búsqueda, es una frase. */
const MAX_PARTIAL_TOKENS = 5;

/**
 * Todas las palabras existen pero ningún producto las tiene juntas.
 * Saca de a una, empezando por la que menos define el producto:
 * color / detalle antes que tipo ("botas blancas" → "botas").
 */
function dropLeastImportant(
  products: GroupedProduct[],
  known: string[],
  dict: SearchDictionary,
  rank: RankFn
): { hits: ScoredSearchHit[]; query: string; dropped: string[] } | null {
  const tokens = contentTokens(known).filter((t) => !FILLER.has(t));
  if (tokens.length === 0 || tokens.length > MAX_PARTIAL_TOKENS) return null;

  const types = new Set<string>();
  for (const p of products) {
    for (const t of tokenizeNormalized(normalizeText(`${p.Filtro1 ?? ""} ${p.Categoria ?? ""}`))) {
      types.add(stemEsToken(t));
    }
  }
  const canonicalOf = (t: string) => resolveSearchQuery(t, dict).resolvedTokens[0] ?? t;
  const isType = (t: string) =>
    dict.byCanonical.get(canonicalOf(t))?.kind === "product_type";
  const asksForType = tokens.some(isType);
  const weight = (t: string) => {
    if (isType(t)) return 3;
    return types.has(stemEsToken(canonicalOf(t))) ? 2 : 1;
  };
  const isAudience = (t: string) => AUDIENCE.has(canonicalOf(t));

  const removable = tokens
    .map((t, i) => ({ i, w: weight(t), keep: isAudience(t) }))
    .filter((x) => !x.keep);

  // Si ya se sacó relleno ("talle", "sin"), vale la pena probar sin descartar nada más.
  const options: Array<{ drop: Set<number>; cost: number }> = [];
  for (let mask = tokens.length < known.length ? 0 : 1; mask < 1 << removable.length; mask++) {
    const drop = new Set<number>();
    let cost = 0;
    removable.forEach((x, bit) => {
      if (mask & (1 << bit)) {
        drop.add(x.i);
        cost += x.w;
      }
    });
    if (drop.size < tokens.length) options.push({ drop, cost });
  }
  // A igual costo, se conserva lo que se escribió primero.
  options.sort((a, b) => a.cost - b.cost || Math.min(...b.drop, 99) - Math.min(...a.drop, 99));

  for (const { drop } of options) {
    const kept = tokens.filter((_, i) => !drop.has(i));
    // "texanas bajas" sin texanas no es "cualquier cosa baja".
    if (asksForType && !kept.some((t) => isType(t) || isAudience(t))) continue;
    const query = kept.join(" ");
    const hits = rank(products, query, dict);
    if (hits.length > 0) {
      return { hits, query, dropped: tokens.filter((_, i) => drop.has(i)) };
    }
  }
  return null;
}

function suggestFromVocab(
  tokens: string[],
  vocab: Set<string>,
  dict: SearchDictionary,
  products: GroupedProduct[]
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const t of tokens) {
    if (t.length < 3) continue;
    // keywords del diccionario por prefix
    for (const [canonical, kw] of dict.byCanonical) {
      if (canonical.startsWith(t) || stemEsToken(canonical) === stemEsToken(t)) {
        if (!seen.has(kw.displayLabel)) {
          seen.add(kw.displayLabel);
          out.push(kw.displayLabel);
        }
      }
    }
    // tipos frecuentes del catálogo (Filtro1)
    const counts = new Map<string, number>();
    for (const p of products) {
      const f1 = (p.Filtro1 ?? "").trim();
      if (!f1) continue;
      const n = normalizeText(f1);
      if (n.startsWith(t) || stemEsToken(n) === stemEsToken(t) || n.includes(t)) {
        counts.set(f1, (counts.get(f1) ?? 0) + 1);
      }
    }
    for (const [label] of [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)) {
      if (!seen.has(label)) {
        seen.add(label);
        out.push(label);
      }
    }
  }

  // Si no hay nada, top tipos del catálogo
  if (out.length === 0) {
    const counts = new Map<string, number>();
    for (const p of products) {
      const f1 = (p.Filtro1 ?? "").trim();
      if (f1) counts.set(f1, (counts.get(f1) ?? 0) + 1);
    }
    for (const [label] of [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)) {
      out.push(label);
    }
  }

  return out.slice(0, 6);
}
