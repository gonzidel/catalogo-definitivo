/**
 * Textos para Mercado Libre: family_name y descripción. Módulo PURO (sin red ni base).
 *
 * Reglas (skill meli-publicaciones, references/titulos-y-descripciones.md):
 *  - La cuenta usa User Products: se envía family_name y ML genera el título.
 *  - Estructura oficial (guía ML): Producto + Marca + Modelo + datos extra.
 *  - Sin palabras de relleno ("oferta", "promo", "envío gratis"...), sin símbolos, sin duplicar palabras.
 *  - Descripción en texto plano: sin HTML, sin emojis, sin datos de contacto ni links.
 *  - Todo dato del texto sale de la base; si falta, la línea se omite. No se inventa nada.
 *
 * Solo sintaxis "borrable" de TypeScript: se prueba con node y corre en Deno sin cambios.
 */

/** Marca que se publica cuando el producto no tiene marca propia cargada (decisión del negocio). */
export const DEFAULT_MELI_BRAND = "FYL";

export const GENDER_LABEL = {
  mujer: "Mujer",
  hombre: "Hombre",
  ninas: "Niñas",
  ninos: "Niños",
} as const;
export type Gender = keyof typeof GENDER_LABEL;

const GENDER_PHRASE: Record<Gender, string> = {
  mujer: "mujer",
  hombre: "hombre",
  ninas: "niñas",
  ninos: "niños",
};

/** Palabras y frases que no pueden aparecer (sin tildes, minúsculas). */
const BANNED_PHRASES = [
  "oferta", "ofertas", "promo", "promos", "promocion", "promociones", "liquidacion", "imperdible",
  "barato", "baratos", "barata", "baratas", "gratis", "envio gratis", "el mejor", "calidad premium",
  "excelente calidad", "super oferta", "descuento",
];

const MAX_DESCRIPTION = 50000;

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function normalizeForMatch(s: string): string {
  return stripAccents(s).toLowerCase().replace(/[^a-z0-9ñ ]/g, " ").replace(/\s+/g, " ").trim();
}

/** Devuelve las palabras o frases prohibidas que contiene el texto. */
export function findBannedPhrases(text: string): string[] {
  const hay = ` ${normalizeForMatch(text)} `;
  return BANNED_PHRASES.filter((p) => hay.includes(` ${p} `));
}

/** Datos de contacto, links y redes: prohibidos por la política de ML en descripción y título. */
export function findContactViolations(text: string): string[] {
  const found: string[] = [];
  const t = text;
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(t) || t.includes("@")) found.push("email_o_arroba");
  if (/https?:\/\/|www\.|\.com\b|\.com\.ar\b|\.ar\b/i.test(t)) found.push("url");
  if (/\b(whats\s?app|wsp|wpp|instagram|insta|facebook|telegram|tiktok)\b/i.test(stripAccents(t))) found.push("red_social");
  if (/\b(llamanos|escribinos|contactanos|consultanos|mensajeanos|tel|cel|celular|telefono)\b/i.test(stripAccents(t))) {
    found.push("invitacion_a_contacto");
  }
  // Secuencias largas de dígitos (teléfonos, CBU, DNI): 7 o más dígitos, con o sin separadores.
  if (/(?:\d[\s.\-()]?){7,}/.test(t)) found.push("numero_largo");
  return found;
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Para family_name: solo letras, números y espacios. */
function cleanWords(s: string): string {
  return collapse(s.replace(/[^\p{L}\p{N} ]/gu, " "));
}

function titleCase(s: string): string {
  return cleanWords(s)
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

export type FamilyNameInput = {
  /** Tag1 normalizado al tipo de producto, p. ej. "Sandalia". */
  tipo: string;
  /** Tag2, p. ej. "Taco". Opcional; se omite si repite el tipo. */
  detalle?: string | null;
  genero: Gender;
  /** Vacía = marca por defecto (FYL). SOLO se valida: la marca va en el atributo BRAND, no en el nombre. */
  marca?: string | null;
  /** Nombre del producto en FyL, p. ej. "363". SOLO se valida: va en MODEL y en el SKU, no en el nombre. */
  modelo: string;
  /** Material de la capellada, p. ej. "Cuero Sintético". Opcional. */
  material?: string | null;
  /** Altura del taco en cm, p. ej. 5.5. Solo se usa si el detalle menciona "taco". */
  alturaCm?: number | null;
  /**
   * Largo máximo. ML arma el título final sumando color y talle al family_name ("... Negro 38 Ar"), y el
   * tope del título es 60: quien llama debe pasar 60 - (largo del color + 7).
   */
  maxLen?: number;
};

export type FamilyNameOutput = { familyName: string; dropped: string[]; brand: string };

/** "5.5cm" -> 5.5. Devuelve null si no hay un número seguido de cm. */
export function parseHeightCm(text: string | null | undefined): number | null {
  const m = /(\d+(?:[.,]\d+)?)\s*cm/i.exec(String(text ?? ""));
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function buildFamilyName(input: FamilyNameInput): Result<FamilyNameOutput> {
  const maxLen = input.maxLen ?? 42;
  const tipo = titleCase(input.tipo ?? "");
  const brand = cleanWords(input.marca ?? "") || DEFAULT_MELI_BRAND;
  const modelo = cleanWords(input.modelo ?? "");
  const generoLabel = GENDER_LABEL[input.genero];
  const detalle0 = titleCase(input.detalle ?? "");
  const material0 = titleCase(input.material ?? "");

  if (!tipo) return { ok: false, error: "falta_tipo" };
  if (!modelo) return { ok: false, error: "falta_modelo" };
  if (!generoLabel) return { ok: false, error: "genero_invalido" };

  // Se validan todos los textos que van a ML, aunque marca y modelo no formen parte del nombre.
  // Marca y modelo se revisan CRUDOS: al limpiarlos se pierden símbolos como "@" o ".com" y el contacto pasaría.
  for (const [campo, valor] of [["tipo", tipo], ["marca", input.marca ?? ""], ["modelo", input.modelo ?? ""], ["detalle", detalle0], ["material", material0]] as const) {
    const banned = findBannedPhrases(valor);
    if (banned.length) return { ok: false, error: `palabra_prohibida_en_${campo}:${banned.join(",")}` };
    const contact = findContactViolations(valor);
    if (contact.length) return { ok: false, error: `contacto_en_${campo}:${contact.join(",")}` };
  }

  // No repetir palabras (p. ej. Zapatilla > Zapatilla). Comparación sin tildes ni mayúsculas.
  const seen = new Set<string>();
  const uniqueWords = (text: string, keepNumbers = false) =>
    text.split(" ").filter((w) => {
      const k = normalizeForMatch(w);
      if (!w || (seen.has(k) && !(keepNumbers && /\d/.test(w)))) return false;
      seen.add(k);
      return true;
    }).join(" ");

  const parts: Record<string, string> = {};
  parts.tipo = uniqueWords(tipo);
  parts.genero = uniqueWords(generoLabel);
  parts.detalle = uniqueWords(detalle0);
  const esTaco = normalizeForMatch(detalle0).split(" ").some((w) => w.startsWith("taco"));
  const altura = esTaco && input.alturaCm && input.alturaCm > 0
    ? `${String(Number(input.alturaCm.toFixed(1))).replace(".", ",")} Cm`
    : "";
  parts.altura = altura;
  parts.material = uniqueWords(material0);

  // Orden: Producto + Género + Detalle + Altura + Material. Se recorta desde el final de menor prioridad.
  const order = ["tipo", "genero", "detalle", "altura", "material"] as const;
  const dropOrder = ["material", "altura", "detalle"] as const;
  const compose = (skip: Set<string>) => collapse(order.filter((k) => !skip.has(k)).map((k) => parts[k]).join(" "));

  const skip = new Set<string>();
  const dropped: string[] = [];
  let name = compose(skip);
  for (const k of dropOrder) {
    if (name.length <= maxLen) break;
    if (!parts[k]) continue;
    skip.add(k);
    dropped.push(k);
    name = compose(skip);
  }
  if (name.length > maxLen) return { ok: false, error: `family_name_largo:${name.length}>${maxLen}` };
  if (name.split(" ").length < 2) return { ok: false, error: "family_name_demasiado_corto" };

  return { ok: true, value: { familyName: name, dropped, brand } };
}

/**
 * Largo del PIE que ML pide en la guía de talles. Si la tabla de FyL es de largo de plantilla, el pie es la plantilla
 * menos un ajuste fijo (meli_settings.insole_to_foot_cm, 1,5 cm por defecto). Una décima de precisión.
 */
export function footLengthCm(measureType: string, measureCm: number, insoleToFootCm: number): number {
  const off = measureType === "largo_plantilla" ? insoleToFootCm : 0;
  return Math.round((Number(measureCm) - off) * 10) / 10;
}

export type FootMapRow = { label: string; cm: number };
export type FootMapResult =
  | {
      ok: true;
      /** Talle marcado -> talle de ML. */
      sizeMap: Record<string, number>;
      /** Filas de la guía de ML: talle de ML y largo del pie. */
      footRows: Array<{ label: string; cm: number }>;
      /** Corrimiento de la tabla: talle de ML = talle marcado + shift (-1 = el calzado calza un talle más chico). */
      shift: number;
      /** Corrimiento que pedían las medidas antes de limitarlo a 0 hacia arriba (> 0 = el calzado calza más grande). */
      rawShift: number;
      /** Mayor diferencia (en talles) entre lo que pide una fila y el corrimiento de la tabla. >= 2 = medidas dispares. */
      maxDeviation: number;
    }
  | { ok: false; error: string };

/**
 * Talle de Mercado Libre de cada fila de una tabla de FyL (NEGOCIO CONFIRMADO 2026-10-28): el talle de ML es el que
 * corresponde al PIE calculado (medida del calzado menos holgura si la tabla es de plantilla), no el número marcado: un 36 con
 * 24 cm de plantilla y 1 cm de holgura da pie 23 cm = talle estándar 35.
 * Cada fila pide su talle estándar más cercano; como los talles de un calzado pueden avanzar a otro paso que el estándar
 * (0,5 cm contra 0,67 cm), mover fila por fila haría chocar talles. Por eso se aplica UN corrimiento a toda la tabla: la
 * mediana (redondeada) de lo que pide cada fila. Así los talles quedan en orden, de a uno y sin choques. El talle MARCADO se
 * conserva en `sizeMap` (marcado -> ML) para descontar el stock del talle real.
 * Falla si un talle no es un número entero, si el pie queda a más de 0,4 cm de todo talle de la referencia o si el pie es inválido.
 */
export function mapFootToSizes(
  rows: FootMapRow[],
  measureType: string,
  allowanceCm: number,
  standard: Array<{ size: number; foot_cm: number }>,
): FootMapResult {
  if (!rows.length) return { ok: false, error: "tabla_vacia" };
  const off = measureType === "largo_plantilla" ? allowanceCm : 0;
  const parsed: Array<{ label: string; n: number; foot: number; want: number }> = [];
  for (const r of rows) {
    const label = String(r.label).trim();
    if (!/^\d{1,2}$/.test(label)) return { ok: false, error: `talle_no_numerico:${label}` };
    const foot = Math.round((Number(r.cm) - off) * 10) / 10;
    if (!(foot > 0)) return { ok: false, error: `largo_de_pie_invalido:${label}` };
    let best: { size: number; diff: number } | null = null;
    for (const s of standard) {
      const diff = Math.abs(Number(s.foot_cm) - foot);
      if (!best || diff < best.diff) best = { size: Number(s.size), diff };
    }
    if (!best || best.diff > 0.4) return { ok: false, error: `pie_fuera_de_referencia:${label}` };
    parsed.push({ label, n: Number(label), foot, want: best.size });
  }
  const deltas = parsed.map((r) => r.want - r.n).sort((x, y) => x - y);
  const mid = deltas.length >> 1;
  const median = deltas.length % 2 ? deltas[mid] : (deltas[mid - 1] + deltas[mid]) / 2;
  // NEGOCIO CONFIRMADO 2026-10-28: solo se corre hacia ABAJO (el calzado calza más chico que su número). Si calza más
  // grande, los talles se publican con el número marcado (36 sigue siendo 36); las medidas de pie igual se mandan reales.
  const rawShift = Math.round(median);
  const shift = Math.min(rawShift, 0);
  const sizeMap: Record<string, number> = {};
  const seen = new Set<number>();
  const footRows: Array<{ label: string; cm: number }> = [];
  let maxDeviation = 0;
  for (const r of parsed) {
    const mlSize = r.n + shift;
    if (seen.has(mlSize)) return { ok: false, error: `talles_repetidos:${r.label}` };
    seen.add(mlSize);
    sizeMap[r.label] = mlSize;
    footRows.push({ label: String(mlSize), cm: r.foot });
    maxDeviation = Math.max(maxDeviation, Math.abs(r.want - r.n - shift));
  }
  footRows.sort((x, y) => Number(x.label) - Number(y.label));
  return { ok: true, sizeMap, footRows, shift, rawShift, maxDeviation };
}

export type SizeRow = { label: string; cm: number };

export type DescriptionInput = {
  tipo: string;
  detalle?: string | null;
  genero: Gender;
  marca?: string | null;
  modelo: string;
  /** Color del ítem, si la descripción es por color. */
  color?: string | null;
  capellada?: string | null;
  materialBase?: string | null;
  alturaBase?: string | null;
  /** Filas de la tabla de talles (largo del pie en cm). */
  sizeRows?: SizeRow[];
  /** Primera línea (palabras que la gente busca). Si falta, se arma con tipo + detalle + género. */
  headline?: string | null;
};

const ALLOWED_CHARS = /[^\p{L}\p{N} \n.,:;\-\/()%'+¿?¡!]/gu;

function fmtCm(n: number): string {
  return String(Number(n.toFixed(2))).replace(".", ",");
}

function plainLine(s: string): string {
  return s.replace(ALLOWED_CHARS, "").replace(/[ \t]+/g, " ").trim();
}

export function buildDescription(input: DescriptionInput): Result<string> {
  const tipo = titleCase(input.tipo ?? "");
  const brand = cleanWords(input.marca ?? "") || DEFAULT_MELI_BRAND;
  const modelo = cleanWords(input.modelo ?? "");
  const detalle = titleCase(input.detalle ?? "");
  if (!tipo) return { ok: false, error: "falta_tipo" };
  if (!modelo) return { ok: false, error: "falta_modelo" };
  if (!GENDER_PHRASE[input.genero]) return { ok: false, error: "genero_invalido" };

  const lines: string[] = [];

  // Primera línea: repite las palabras que la gente busca. Sin marca ni código (van en la ficha técnica) y sin saludos.
  const extra = detalle && !normalizeForMatch(tipo).split(" ").includes(normalizeForMatch(detalle)) ? ` ${detalle}` : "";
  const headline = plainLine(String(input.headline ?? "")) || `${tipo}${extra} para ${GENDER_PHRASE[input.genero]}`;
  lines.push(headline);
  lines.push("Se vende por par. Incluye 1 par.");

  const color = cleanWords(input.color ?? "");
  const feats: string[] = [];
  if (color) feats.push(`- Color: ${color}`);
  if (input.capellada) feats.push(`- Material de la capellada: ${plainLine(input.capellada)}`);
  if (input.materialBase) feats.push(`- Material de la base: ${plainLine(input.materialBase)}`);
  if (input.alturaBase) feats.push(`- Altura de la base: ${plainLine(input.alturaBase)}`);
  if (feats.length) {
    lines.push("", "CARACTERÍSTICAS", ...feats);
  }

  const rows = (input.sizeRows ?? []).filter((r) => r.label && Number.isFinite(r.cm) && r.cm > 0);
  if (rows.length) {
    lines.push("", "MEDIDAS", "Largo del pie por talle:");
    for (const r of rows) lines.push(`- Talle ${plainLine(r.label)}: ${fmtCm(r.cm)} cm`);
  }

  // La marca y el modelo no aparecen en el texto, pero se validan igual (no pueden traer contacto ni relleno).
  const guard = `${input.marca ?? ""} ${input.modelo ?? ""}`;
  const gb = findBannedPhrases(guard);
  if (gb.length) return { ok: false, error: `palabra_prohibida:${gb.join(",")}` };
  const gc = findContactViolations(guard);
  if (gc.length) return { ok: false, error: `contacto:${gc.join(",")}` };

  const text = lines.map((l) => (l.startsWith("- ") ? l : plainLine(l))).join("\n");
  const banned = findBannedPhrases(text);
  if (banned.length) return { ok: false, error: `palabra_prohibida:${banned.join(",")}` };
  const contact = findContactViolations(text);
  if (contact.length) return { ok: false, error: `contacto:${contact.join(",")}` };
  if (text.length > MAX_DESCRIPTION) return { ok: false, error: "descripcion_larga" };
  return { ok: true, value: text };
}
