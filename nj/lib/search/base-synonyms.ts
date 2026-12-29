/**
 * Sinónimos y errores de tipeo reales (search_events, 30 días al 2026-12-29).
 * Se suman al diccionario de la base (/admin/search); si un alias está en los
 * dos lados, gana el de la base.
 */
import { normalizeText } from "@/lib/search/normalize";
import type { SearchDictionaryRow } from "@/lib/search/types";

const GROUPS: Array<[canonical: string, label: string, kind: string, aliases: string[]]> = [
  ["sandalia", "Sandalia", "product_type", [
    "sandalias", "zandalia", "zandalias", "zandalua", "zandal", "zand", "andalia", "andalias",
  ]],
  ["zapatilla", "Zapatilla", "product_type", ["sapatilla", "sapatillas", "zapatil", "apatilla", "apatillas"]],
  ["zapato", "Zapato", "product_type", ["zapatos", "sapato", "sapatos", "zapatito", "zapatitos"]],
  ["ojota", "Ojota", "product_type", ["hojota", "hojotas", "ijota", "ijotas"]],
  ["bota", "Bota", "product_type", ["botas", "vota", "votas"]],
  ["texanas", "Texanas", "product_type", [
    "texana", "texan", "texanaa", "tejana", "tejanas", "botastexana", "botastexanas",
  ]],
  ["zueco", "Zueco", "product_type", ["zuecos", "sueco", "suecos", "suecoz"]],
  ["chatita", "Chatita", "product_type", [
    "chatitas", "chata", "chatas", "balerina", "balerinas", "ballerina", "ballerinas",
    "bailarina", "bailarinas", "vallerina", "vallerinas",
  ]],
  ["bikini", "Bikini", "product_type", [
    "bikinis", "vikini", "vikinis", "vikines", "viki", "biquini", "biquinis", "nikini",
    "malla", "mallas", "maya", "mayas", "tankini", "tanquini", "tanquinis",
  ]],
  ["bermuda", "Bermuda", "product_type", ["bermudas", "vermuda", "vermudas", "vermudad"]],
  ["short", "Short", "product_type", ["shorts", "chort", "chorts", "shord", "shor", "shot"]],
  ["pollera", "Pollera", "product_type", ["polleras", "falda", "faldas"]],
  ["blazer", "Blazer", "product_type", ["blazers", "saco", "sacos", "blaizer", "bleizer"]],
  // Sin "calza" a secas: como comienzo de palabra también trae todo "calzado".
  ["calzas", "Calzas", "product_type", ["calsa", "calsas", "leggin", "leggins", "legging", "leggings"]],
  ["palazo", "Palazo", "product_type", ["palazos", "palazzo", "palazzos", "palaso", "palasos", "palzao"]],
  ["jean", "Jean", "product_type", ["jeans", "yean", "yeans", "jens"]],
  ["monito", "Monito", "product_type", ["monitos", "enterito", "enteritos", "enterizo", "enterizos"]],
  ["remera", "Remera", "product_type", ["remeras", "remeron", "remerones", "remerita", "remeritas"]],
  ["body", "Body", "product_type", ["bodys", "bodi", "bodis", "bodie", "bodies"]],
  ["billetera", "Billetera", "product_type", ["billeteras", "villetera", "villeteras", "monedero", "monederos"]],
  ["mochila", "Mochila", "product_type", ["mochilas", "mochilita", "mochilitas"]],
  ["lenceria", "Lencería", "product_type", ["bombacha", "bombachas", "tanga", "tangas", "lanceria"]],
  ["ninos", "Niños", "attribute", [
    "nino", "nina", "ninas", "nene", "nenes", "nena", "nenas", "infantil", "infantiles",
  ]],
  ["hombre", "Hombre", "attribute", ["hombres", "masculino", "masculinos", "caballero", "caballeros"]],
  ["blanco", "Blanco", "color", ["blanca", "blancos", "blancas"]],
];

export const BASE_SYNONYM_ROWS: SearchDictionaryRow[] = GROUPS.flatMap(
  ([canonical, label, kind, aliases]) =>
    [canonical, ...aliases].map((alias) => ({
      canonical,
      display_label: label,
      keyword_kind: kind,
      alias,
      alias_normalized: normalizeText(alias),
      alias_kind: alias === canonical ? null : "commercial",
    }))
);

/**
 * Segunda lectura de la frase, solo si la primera no encontró nada en stock.
 * "botas largas" no figura en ningún producto: están cargadas como "Caña Alta".
 */
const REWRITES: Array<[RegExp, string]> = [
  [/\bbotas? largas?\b/g, "bota cana alta"],
  [/\b(?:bucaneras?|bukaneras?)\b/g, "bota cana alta"],
  [/\bbot(?:as?|itas?) (te[xj]anas?)\b/g, "$1"],
  [/\bbotas? de nina\b/g, "bota ninos"],
  [/\btrajes? de bano\b/g, "bikini"],
  [/\btacos? (?:finos?|agujas?)\b/g, "estileto"],
  [/\bsin tacos?\b/g, "chatita"],
  // "Zapato" es genérico para la clienta y casi no existe como etiqueta.
  [/\b[zs]apat(?:o|os|ito|itos)\b/g, "calzado"],
];

const WOMEN = /\b(?:(?:de|para) )?(?:dama|damas|mujer|mujeres|senora|senoras)\b/g;

/**
 * Limpieza previa, para todas las búsquedas:
 * - la puntuación no es parte de la palabra ("blusas, remeras");
 * - "de mujer" sobra: todo el catálogo es de mujer salvo lo marcado hombre / niños;
 * - "calza" también es el comienzo de "calzado".
 */
export function cleanQuery(raw: string): string {
  const q = String(raw ?? "").replace(/[,;¿?¡!()"]+/g, " ").replace(/\s+/g, " ").trim();
  const norm = normalizeText(q);
  const women = norm.replace(WOMEN, " ").replace(/\s+/g, " ").trim();
  const base = women !== norm && women.length >= 3 ? women : q;
  return base.replace(/(^|\s)calza(?=\s|$)/gi, "$1calzas");
}

/** Lecturas alternativas de la frase, de menos a más cambiada. */
export function rewriteQuery(raw: string): string[] {
  const out: string[] = [];
  let q = normalizeText(raw);
  const start = q;
  for (const [re, to] of REWRITES) {
    const next = q.replace(re, to).replace(/\s+/g, " ").trim();
    if (next === q || next.length < 2) continue;
    q = next;
    if (q !== start) out.push(q);
  }
  return out;
}

const OFFER_WORDS =
  /^(?:las? |ver )?(?:ofertas?|ofertad|promos?|promocion|promociones|descuentos?|rebajas?|liquidacion)$/;
/** La promo se escribe de mil formas: "2x1", "2x24min", "2 por 24000", "2 pares×$24000". */
const TWO_FOR = /^2 ?(?:x|×|por|pares?)(?: ?[×x$\d].*)?$/;

/** "promo", "ofertas", "2x1" a secas: la clienta quiere la sección, no un producto. */
export function isOffersQuery(raw: string): boolean {
  const q = normalizeText(raw).replace(/[.!]+$/, "");
  return OFFER_WORDS.test(q) || TWO_FOR.test(q);
}
