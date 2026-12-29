/**
 * Códigos de artículo tal como los escribe la clienta:
 * "art. 301", "art470", "articulo leo", "R 3149", "3157" (por R3157), "o84" (por 084).
 */
import { normalizeText } from "@/lib/search/normalize";

const PREFIX = /^(?:articulos?|art|ar|cod(?:igo)?|modelo)(?:\s*[.:#]\s*|\s+)(?=\S)/;
/** "art470", "artf18": prefijo pegado, solo si lo que sigue parece código. */
const GLUED_PREFIX = /^art(?=[a-z]{0,4}\d)/;

export function compactCode(value: string): string {
  return normalizeText(value).replace(/[^a-z0-9ñ]+/g, "");
}

/** Quita "art." y equivalentes. Devuelve null si no había prefijo. */
export function stripArticlePrefix(raw: string): string | null {
  const q = normalizeText(raw);
  for (const re of [PREFIX, GLUED_PREFIX]) {
    if (!re.test(q)) continue;
    const rest = q.replace(re, "").replace(/[.\s]+$/, "").trim();
    if (rest.length >= 2) return rest;
  }
  return null;
}

/**
 * ¿La búsqueda puede ser un código? Una sola pieza corta ("douf", "bik 26"),
 * o cualquier cosa escrita con "art.".
 */
export function looksLikeArticleCode(raw: string): boolean {
  const stripped = stripArticlePrefix(raw);
  const q = stripped ?? normalizeText(raw);
  const compact = compactCode(q);
  if (compact.length < 2 || compact.length > 14) return false;
  const words = q.split(" ").filter(Boolean);
  if (words.length === 1) return true;
  if (stripped) return words.length <= 2;
  return words.length === 2 && /\d/.test(compact) && words[0].length <= 4;
}

/** Formas compactas a comparar contra el código del artículo, de más a menos literal. */
export function articleCodeCandidates(raw: string): string[] {
  const out: string[] = [];
  const add = (v: string) => {
    if (v.length >= 2 && !out.includes(v)) out.push(v);
  };
  add(compactCode(raw));
  const stripped = stripArticlePrefix(raw);
  if (stripped) add(compactCode(stripped));
  for (const c of [...out]) {
    if (/^o\d+$/.test(c)) add(`0${c.slice(1)}`);
  }
  return out;
}

/** "3157" encuentra "R3157": mismo número con una o dos letras adelante. */
export function matchesDigitsOnly(articuloCompact: string, candidate: string): boolean {
  return (
    /^\d{3,}$/.test(candidate) &&
    articuloCompact.length <= candidate.length + 2 &&
    /^[a-z]{1,2}\d+$/.test(articuloCompact) &&
    articuloCompact.endsWith(candidate) &&
    !/\d/.test(articuloCompact.slice(0, articuloCompact.length - candidate.length))
  );
}

/** Busca el artículo exacto; si no hay, el que solo difiere en la letra inicial. */
export function findByArticleCode<T>(
  items: T[],
  raw: string,
  codeOf: (item: T) => string
): T[] {
  if (!looksLikeArticleCode(raw)) return [];
  const candidates = articleCodeCandidates(raw);
  for (const candidate of candidates) {
    const exact = items.filter((item) => compactCode(codeOf(item)) === candidate);
    if (exact.length > 0) return exact;
  }
  for (const candidate of candidates) {
    const near = items.filter((item) =>
      matchesDigitsOnly(compactCode(codeOf(item)), candidate)
    );
    if (near.length > 0) return near;
  }
  return [];
}
