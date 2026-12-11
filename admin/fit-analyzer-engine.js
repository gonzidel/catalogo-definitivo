// admin/fit-analyzer-engine.js — Motor de recomendación FYL (módulo talles/calces).
// Independiente del motor ML (mapFootToSizes). Solo clasifica; no publica en ML.
// Estándar comercial interno FYL V2.2 (2026-12-11): fuente única + aritmética en mm.
// ML sigue con su propia regla (corrimiento solo hacia abajo; D = 0) hasta adopción explícita.

export const ENGINE_ID = "fitAnalyze@v2.2";

/** Offsets dimensionales A–D respecto de la referencia C (no son orden de renumeración). */
export const PROFILE_OFFSETS = Object.freeze({ A: -2, B: -1, C: 0, D: 1 });

/**
 * Identificación canónica de las tablas dimensionales FYL (pie).
 * No son size_charts de ML; la asignación persiste profile_code A–D.
 * EUR/BRA en el nombre son orientativos, no identificación de país.
 */
export const PROFILE_META = Object.freeze({
  A: {
    label: "Muy chico",
    table_name: "FYL A · Calce muy reducido",
    classification: "muy_chico",
    suggested_shift: -2,
    interpretation: "Calce considerablemente reducido",
  },
  B: {
    label: "Chico",
    table_name: "FYL B · Calce reducido / patrón EUR orientativo",
    classification: "chico",
    suggested_shift: -1,
    interpretation: "Calce reducido, compatible con patrón EUR observado (orientativo)",
  },
  C: {
    label: "Normal",
    table_name: "FYL C · Referencia habitual FYL",
    classification: "normal",
    suggested_shift: 0,
    interpretation: "Referencia comercial FYL (conserva talles de fábrica)",
  },
  D: {
    label: "Grande",
    table_name: "FYL D · Calce amplio / patrón BRA orientativo",
    classification: "grande",
    suggested_shift: 1,
    interpretation: "Calce amplio, compatible con patrón BRA observado (orientativo)",
  },
});

/**
 * Configuración central V2.2 (única fuente de verdad).
 * Holguras experimentales, no normativas. Independiente de foot_size_standard (ML).
 */
export const FIT_V2 = Object.freeze({
  version: "2.2",
  base_size: 35,
  base_foot_cm: 22.0,
  base_foot_mm: 220,
  /** Paso exacto 2/3 cm = 20/3 mm entre talles. */
  step_mm_num: 20,
  step_mm_den: 3,
  progression_cm: 2 / 3,
  allowance_closed_cm: 1.0,
  allowance_open_cm: 1.4,
  allowance_closed_mm: 10,
  allowance_open_mm: 14,
  classification_tol_cm: 1 / 3,
  near_limit_mm: 1,
  input_precision_cm: 0.1,
  input_precision_mm: 1,
  size_min: 33,
  size_max: 42,
  /** Talle ancla de la semilla teórica (no implica medición física registrada). */
  reference_size: 37,
  foot_35_cm: 22.0,
});

/**
 * Bandas continuas de desvío (cm) respecto de la base útil C.
 * Intervalos [min, max). Fuera → REVIEW. Derivadas de offset ±½ talle · (2/3) cm.
 * Clasificación operativa: clasificador racional en mm (misma config).
 */
export const PROFILE_DEV_BANDS_CM = Object.freeze({
  A: Object.freeze({ min_cm: -5 / 3, max_cm: -1, min_inclusive: true, max_inclusive: false }),
  B: Object.freeze({ min_cm: -1, max_cm: -1 / 3, min_inclusive: true, max_inclusive: false }),
  C: Object.freeze({ min_cm: -1 / 3, max_cm: 1 / 3, min_inclusive: true, max_inclusive: false }),
  D: Object.freeze({ min_cm: 1 / 3, max_cm: 1, min_inclusive: true, max_inclusive: false }),
});

/** Sistemas nominales orientativos (no convierten automáticamente el perfil dimensional). */
export const NOMINAL_SYSTEMS = Object.freeze({
  ARG: Object.freeze({
    code: "ARG",
    label: "ARG / habitual",
    orientative_shift_to_fyl: 0,
  }),
  EUR: Object.freeze({
    code: "EUR",
    label: "EUR",
    orientative_shift_to_fyl: -1,
  }),
  BRA: Object.freeze({
    code: "BRA",
    label: "BRA",
    orientative_shift_to_fyl: 1,
  }),
  USA: Object.freeze({
    code: "USA",
    label: "USA",
    orientative_shift_to_fyl: null,
  }),
  UNKNOWN: Object.freeze({
    code: "UNKNOWN",
    label: "Desconocida",
    orientative_shift_to_fyl: null,
  }),
});

function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function profileCodes() {
  return ["A", "B", "C", "D"];
}

function offsetToProfile(offset) {
  if (offset === -2) return "A";
  if (offset === -1) return "B";
  if (offset === 0) return "C";
  if (offset === 1) return "D";
  return null;
}

/** C(t) exacto en cm: 22 + (t − 35) · (2/3). */
export function referenceFootCm(factorySize) {
  const size = Number(factorySize);
  if (!Number.isFinite(size)) return null;
  return FIT_V2.base_foot_cm + (size - FIT_V2.base_size) * FIT_V2.progression_cm;
}

/** Pie del perfil: P(t,d)=C(t+d), redondeado a 1 decimal para mostrar. */
export function footLengthCm(factorySize, profileCode = "C") {
  const offset = PROFILE_OFFSETS[String(profileCode || "C").toUpperCase()];
  if (offset == null) return null;
  const exact = referenceFootCm(Number(factorySize) + offset);
  return exact == null ? null : round1(exact);
}

export function allowanceMmForShoeType(shoeType) {
  return shoeType === "abierto" ? FIT_V2.allowance_open_mm : FIT_V2.allowance_closed_mm;
}

export function allowanceForShoeType(shoeType) {
  return shoeType === "abierto" ? FIT_V2.allowance_open_cm : FIT_V2.allowance_closed_cm;
}

/**
 * Valida precisión de 1 mm y convierte a milímetros enteros.
 * @returns {{ ok:true, mm:number } | { ok:false, error:string }}
 */
export function measureToMm(baseCm) {
  const n = Number(baseCm);
  if (!Number.isFinite(n)) return { ok: false, error: "medida_no_numerica" };
  const scaled = n * 10;
  const mm = Math.round(scaled);
  if (Math.abs(scaled - mm) > 1e-8) return { ok: false, error: "precision_invalida" };
  return { ok: true, mm };
}

/**
 * Desvío dimensional en talles (enteros) con aritmética racional en mm.
 * offset −2…+1 → A…D; fuera → revisión.
 *
 * numerator = 3*(baseMm − allowanceMm − 220) − 20*(factorySize − 35)
 * offset = floor((numerator + 10) / 20)
 */
export function dimensionalOffset(factorySize, baseCm, shoeType = "cerrado") {
  const size = Number(factorySize);
  if (!Number.isInteger(size)) return { ok: false, error: "talle_invalido" };
  const measured = measureToMm(baseCm);
  if (!measured.ok) return measured;
  const allowanceMm = allowanceMmForShoeType(shoeType);
  const numerator =
    3 * (measured.mm - allowanceMm - FIT_V2.base_foot_mm) - 20 * (size - FIT_V2.base_size);
  const offset = Math.floor((numerator + 10) / 20);
  return { ok: true, offset, base_mm: measured.mm, allowance_mm: allowanceMm, numerator };
}

function classifyMm(factorySize, baseMm, shoeType = "cerrado") {
  const allowanceMm = allowanceMmForShoeType(shoeType);
  const numerator =
    3 * (baseMm - allowanceMm - FIT_V2.base_foot_mm) - 20 * (factorySize - FIT_V2.base_size);
  const offset = Math.floor((numerator + 10) / 20);
  return { offset, code: offsetToProfile(offset) };
}

function buildFootLengthByProfile() {
  const out = {};
  for (const code of profileCodes()) {
    const row = {};
    for (let size = FIT_V2.size_min; size <= FIT_V2.size_max; size++) {
      row[size] = footLengthCm(size, code);
    }
    out[code] = Object.freeze(row);
  }
  return Object.freeze(out);
}

/**
 * Rangos discretos inclusivos (1 mm) generados con el mismo clasificador.
 * Representan mediciones admitidas; el modelo continuo es [min, max+0.1).
 */
function buildUsefulRanges(shoeType) {
  const out = {};
  for (let size = FIT_V2.size_min; size <= FIT_V2.size_max; size++) {
    const bands = { A: [], B: [], C: [], D: [] };
    for (let mm = 150; mm <= 320; mm++) {
      const { code } = classifyMm(size, mm, shoeType);
      if (code) bands[code].push(mm);
    }
    const row = {};
    for (const code of profileCodes()) {
      const list = bands[code];
      if (!list.length) {
        row[code] = [null, null];
        continue;
      }
      row[code] = [round1(list[0] / 10), round1(list[list.length - 1] / 10)];
    }
    out[size] = Object.freeze(row);
  }
  return Object.freeze(out);
}

function seedFromUseful(map) {
  return Object.freeze(
    Object.entries(map).map(([size_label, measure_cm]) => ({
      size_label: String(size_label),
      measure_cm,
      // Semilla V2.2: valores matemáticos, no mediciones físicas registradas.
      origin: "calculado",
    }))
  );
}

function buildNormalUsefulSeed(shoeType) {
  const allow = allowanceForShoeType(shoeType);
  const map = {};
  for (let size = FIT_V2.size_min; size <= FIT_V2.size_max; size++) {
    map[size] = round1(footLengthCm(size, "C") + allow);
  }
  return seedFromUseful(map);
}

/** Largo de pie (cm) por talle de fábrica y perfil — generado desde FIT_V2. */
export const FOOT_LENGTH_BY_PROFILE = buildFootLengthByProfile();

/** Rangos de base útil medida (1 decimal, inclusivos discretos) — generados. */
export const USEFUL_RANGES_CLOSED = buildUsefulRanges("cerrado");
export const USEFUL_RANGES_OPEN = buildUsefulRanges("abierto");

/** Perfiles A–D con bandas continuas generadas desde PROFILE_DEV_BANDS_CM (única fuente). */
export const DEFAULT_PROFILES = Object.freeze(
  profileCodes().map((code) => {
    const band = PROFILE_DEV_BANDS_CM[code];
    return Object.freeze({
      code,
      ...PROFILE_META[code],
      dev_min_cm: band.min_cm,
      dev_max_cm: band.max_cm,
      min_inclusive: band.min_inclusive,
      max_inclusive: band.max_inclusive,
      interval_label: `[${round2(band.min_cm)}, ${round2(band.max_cm)})`,
    });
  })
);

/** Etiqueta de origen para UI (medido = evidencia física real). */
export function formatOriginLabel(origin) {
  const key = String(origin || "").toLowerCase();
  if (key === "medido") return "Medido";
  if (key === "calculado" || key === "referencia_teorica") return "Calculado";
  if (key === "extrapolado") return "Extrapolado";
  return origin || "—";
}

/** Desvíos ≤ -1,75 cm exigen revisión adicional (magnitud extrema). */
export const EXTREME_NEG_DEV_CM = -1.75;

export const DEFAULT_CONSISTENCY_TOL_CM = 0.8;
export const DEFAULT_PROGRESSION_CM = FIT_V2.progression_cm;

/** Base útil esperada calce normal C — cerrado (pie C + 1,0). */
export const FEMALE_SHOE_SEED = buildNormalUsefulSeed("cerrado");

/** Base útil esperada calce normal C — abierto (pie C + 1,4). */
export const FEMALE_SHOE_SEED_OPEN = buildNormalUsefulSeed("abierto");

export function usefulRangesFor(shoeType) {
  return shoeType === "abierto" ? USEFUL_RANGES_OPEN : USEFUL_RANGES_CLOSED;
}

function nearLimitFor(factorySize, baseMm, shoeType, code) {
  if (!code) return false;
  const left = classifyMm(factorySize, baseMm - FIT_V2.near_limit_mm, shoeType).code;
  const right = classifyMm(factorySize, baseMm + FIT_V2.near_limit_mm, shoeType).code;
  return left !== code || right !== code;
}

function exteriorCandidate(factorySize, baseMm, shoeType, offset) {
  if (offset > 1) {
    const near = classifyMm(factorySize, baseMm - FIT_V2.near_limit_mm, shoeType).code;
    if (near === "D") return "D";
    return null;
  }
  if (offset < -2) {
    const near = classifyMm(factorySize, baseMm + FIT_V2.near_limit_mm, shoeType).code;
    if (near === "A") return "A";
    return null;
  }
  return null;
}

/**
 * Clasifica una medida de base útil (cm) según talle de fábrica y abierto/cerrado.
 * Usa el clasificador racional; los rangos visuales se generan con la misma regla.
 */
export function classifyUsefulMeasure(sizeLabel, measureCm, shoeType = "cerrado") {
  const parsed = parseSizeToken(sizeLabel);
  if (!parsed.ok || !Number.isFinite(measureCm) || parsed.isDouble) return null;
  const size = Math.round(parsed.primary);
  if (size < FIT_V2.size_min || size > FIT_V2.size_max) return null;

  const dim = dimensionalOffset(size, measureCm, shoeType);
  if (!dim.ok) {
    return {
      code: null,
      size,
      out_of_range: true,
      precision_error: dim.error,
      near_limit: false,
      candidate_profile: null,
    };
  }

  const code = offsetToProfile(dim.offset);
  const ranges = usefulRangesFor(shoeType)[size];
  const range = code && ranges ? ranges[code] : null;
  const near_limit = code ? nearLimitFor(size, dim.base_mm, shoeType, code) : false;
  const candidate_profile = code
    ? null
    : exteriorCandidate(size, dim.base_mm, shoeType, dim.offset);

  if (!code) {
    return {
      code: null,
      size,
      out_of_range: true,
      offset: dim.offset,
      near_limit: !!candidate_profile,
      candidate_profile,
      range: dim.offset < -2 ? ranges?.A : ranges?.D,
    };
  }

  return {
    code,
    ...PROFILE_META[code],
    size,
    range,
    offset: dim.offset,
    near_limit,
    candidate_profile: null,
  };
}

/**
 * Equivalencia nominal orientativa (no altera el perfil dimensional).
 * @param {number|string} factorySize
 * @param {string} systemCode ARG|EUR|BRA|USA|UNKNOWN
 * @param {{ manufacturerChart?: Record<string,string|number>|null }} [opts]
 */
export function evaluateNominalReference(factorySize, systemCode = "UNKNOWN", opts = {}) {
  const parsed = parseSizeToken(factorySize);
  const system =
    NOMINAL_SYSTEMS[String(systemCode || "UNKNOWN").toUpperCase()] || NOMINAL_SYSTEMS.UNKNOWN;
  const chart = opts.manufacturerChart || null;

  let factoryLabel = parsed.ok ? parsed.label : String(factorySize ?? "");
  let nominalProbable = null;
  let orientativeProfile = null;
  let source = "none";

  if (chart && factoryLabel && chart[factoryLabel] != null) {
    nominalProbable = String(chart[factoryLabel]);
    source = "manufacturer_chart";
  } else if (parsed.ok && !parsed.isDouble && system.orientative_shift_to_fyl != null) {
    const shift = system.orientative_shift_to_fyl;
    // Impreso del sistema → equivalente FYL habitual: factory + shift.
    nominalProbable = String(parsed.primary + shift);
    source = "orientative_pattern";
    if (shift === -1) orientativeProfile = "B";
    else if (shift === 1) orientativeProfile = "D";
    else if (shift === 0) orientativeProfile = "C";
  } else if (parsed.ok && system.code === "ARG") {
    nominalProbable = parsed.label;
    source = "orientative_pattern";
    orientativeProfile = "C";
  }

  return {
    system: system.code,
    system_label: system.label,
    factory_size: factoryLabel,
    nominal_probable: nominalProbable,
    orientative_profile: orientativeProfile,
    orientative_shift_to_fyl: system.orientative_shift_to_fyl,
    source,
    note:
      system.code === "USA"
        ? "USA no tiene desplazamiento fijo en V2.2; no se infiere automáticamente."
        : system.code === "UNKNOWN"
          ? "Numeración internacional desconocida: solo resultado dimensional."
          : null,
  };
}

function expectedNormalUsefulCm(parsed, shoeType) {
  const allow = allowanceForShoeType(shoeType);
  if (!parsed?.ok) return null;
  if (parsed.isDouble) {
    const a = footLengthCm(parsed.parts[0], "C");
    const b = footLengthCm(parsed.parts[1], "C");
    if (a == null || b == null) return null;
    return {
      ref_cm: round2((a + b) / 2 + allow),
      origin: "calculado",
    };
  }
  const foot = footLengthCm(Math.round(parsed.primary), "C");
  if (foot == null) return null;
  return {
    ref_cm: round2(foot + allow),
    origin: "calculado",
  };
}

export function normalizeSizeLabel(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .replace(/,/g, ".");
}

export function sizeKey(label) {
  return normalizeSizeLabel(label).toLowerCase().replace(/\s+/g, "");
}

/** Parsea "37", "37.5", "37/38". Doble = { isDouble, parts, midpoint }. */
export function parseSizeToken(raw) {
  const label = normalizeSizeLabel(raw);
  if (!label) return { ok: false, error: "Talle vacío" };
  const key = sizeKey(label);
  if (label.includes("/")) {
    const parts = label.split("/").map((p) => p.trim());
    if (parts.length !== 2) return { ok: false, error: `Talle doble inválido: ${label}` };
    const nums = parts.map((p) => Number(p.replace(",", ".")));
    if (nums.some((n) => !Number.isFinite(n))) {
      return { ok: false, error: `Talle doble no numérico: ${label}` };
    }
    return {
      ok: true,
      label,
      key,
      isDouble: true,
      parts: nums,
      midpoint: (nums[0] + nums[1]) / 2,
      primary: nums[0],
    };
  }
  const n = Number(label.replace(",", "."));
  if (!Number.isFinite(n)) {
    return { ok: false, error: `Talle no numérico: ${label}`, label, key, isDouble: false };
  }
  return { ok: true, label, key, isDouble: false, parts: [n], midpoint: n, primary: n };
}

function formatSizeNumber(value) {
  if (!Number.isFinite(value)) return null;
  return String(Math.round(value * 100) / 100);
}

/** Desplaza talles numéricos simples o dobles sin alterar la medida física. */
export function shiftSizeLabel(label, shift) {
  const parsed = parseSizeToken(label);
  const amount = Number(shift);
  if (!parsed.ok || !Number.isInteger(amount)) return null;
  return parsed.parts.map((part) => formatSizeNumber(part + amount)).join("/");
}

/**
 * Construye la equivalencia fábrica → comercial. Una corrección no confirmada
 * se muestra en preview, pero no queda habilitada para persistir.
 * V2.2: flag comercial off; no ampliar esta ruta.
 */
export function buildCommercialCurve({
  factorySizes = [],
  profileCode = "C",
  numberingPolicy = "keep_original",
  suggestedShift,
  confirmCorrection = false,
} = {}) {
  const profile = String(profileCode || "C").trim().toUpperCase();
  const validPolicy = ["keep_original", "commercial_corrected", "shared_base"].includes(numberingPolicy)
    ? numberingPolicy
    : "keep_original";
  const defaultShift = PROFILE_META[profile]?.suggested_shift ?? 0;
  const requestedShift = Number.isInteger(Number(suggestedShift)) ? Number(suggestedShift) : defaultShift;
  // V2: A−2 B−1 C0 D+1 en FYL cuando commercial_corrected. ML no adopta D+1 todavía.
  const effectiveShift =
    validPolicy === "keep_original" || validPolicy === "shared_base" ? 0 : requestedShift;

  const rows = (Array.isArray(factorySizes) ? factorySizes : [])
    .map((raw) => normalizeSizeLabel(raw))
    .filter(Boolean)
    .map((factorySize) => {
      const shifted =
        validPolicy === "commercial_corrected"
          ? shiftSizeLabel(factorySize, effectiveShift)
          : factorySize;
      return {
        factory_size: factorySize,
        commercial_size: shifted || factorySize,
        shift_applied: validPolicy === "commercial_corrected" ? effectiveShift : 0,
      };
    });

  return {
    rows,
    ready_to_persist: validPolicy !== "commercial_corrected" || !!confirmCorrection,
    suggested_shift: effectiveShift,
    numbering_policy: validPolicy,
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return round2((sorted[mid - 1] + sorted[mid]) / 2);
  return round2(sorted[mid]);
}

/** index: size_key → row; also numeric map for midpoint doubles */
export function indexReferenceRows(rows) {
  const byKey = new Map();
  const byNum = new Map();
  for (const row of rows || []) {
    const parsed = parseSizeToken(row.size_label);
    const key = row.size_key || (parsed.ok ? parsed.key : sizeKey(row.size_label));
    const entry = {
      size_label: row.size_label,
      size_key: key,
      measure_cm: Number(row.measure_cm),
      origin: row.origin || "extrapolado",
      is_double: !!row.is_double || (parsed.ok && parsed.isDouble),
    };
    byKey.set(key, entry);
    if (parsed.ok && !parsed.isDouble) byNum.set(parsed.primary, entry);
  }
  return { byKey, byNum };
}

function lookupShoeRef(index, parsed) {
  if (!parsed.ok) return null;
  const direct = index.byKey.get(parsed.key);
  if (direct) return direct;
  if (parsed.isDouble) {
    const a = index.byNum.get(parsed.parts[0]);
    const b = index.byNum.get(parsed.parts[1]);
    if (a && b) {
      return {
        size_label: parsed.label,
        size_key: parsed.key,
        measure_cm: round2((a.measure_cm + b.measure_cm) / 2),
        origin: a.origin === "medido" && b.origin === "medido" ? "medido" : "extrapolado",
        is_double: true,
        derived_from: [a.size_label, b.size_label],
      };
    }
    if (Number.isFinite(parsed.midpoint)) {
      const lower = [...index.byNum.keys()].filter((n) => n <= parsed.midpoint).sort((x, y) => y - x)[0];
      const upper = [...index.byNum.keys()].filter((n) => n >= parsed.midpoint).sort((x, y) => x - y)[0];
      if (lower != null && upper != null && lower !== upper) {
        const lo = index.byNum.get(lower);
        const hi = index.byNum.get(upper);
        const t = (parsed.midpoint - lower) / (upper - lower);
        return {
          size_label: parsed.label,
          size_key: parsed.key,
          measure_cm: round2(lo.measure_cm + t * (hi.measure_cm - lo.measure_cm)),
          origin: "extrapolado",
          is_double: true,
          derived_from: [lo.size_label, hi.size_label],
        };
      }
    }
  }
  return null;
}

/**
 * Clasifica desvío continuo (cm vs base C) con intervalos [min, max).
 * Fuente: PROFILE_DEV_BANDS_CM. Preferir classifyUsefulMeasure (mm) en el flujo V2.2.
 */
export function classifyDeviation(devCm, profiles = DEFAULT_PROFILES) {
  if (devCm == null || !Number.isFinite(devCm)) return null;
  const list = Array.isArray(profiles) && profiles.length ? profiles : DEFAULT_PROFILES;
  for (const band of list) {
    const min = band.dev_min_cm;
    const max = band.dev_max_cm;
    const minOk = min == null || (band.min_inclusive === false ? devCm > min : devCm >= min);
    const maxOk = max == null || (band.max_inclusive === false ? devCm < max : devCm <= max);
    if (minOk && maxOk) {
      return { code: band.code, ...PROFILE_META[band.code], band };
    }
  }
  return null;
}

function majorityProfileCode(codes) {
  const counts = {};
  for (const code of codes) counts[code] = (counts[code] || 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || null;
}

/**
 * @param {object} input
 * @param {string} input.familyCode
 * @param {'abierto'|'cerrado'} input.shoeType
 * @param {'individual'|'compartida'} input.baseType
 * @param {string} [input.methodCode]
 * @param {string} [input.nominalSystem] ARG|EUR|BRA|USA|UNKNOWN
 * @param {object} [input.manufacturerChart] mapa talle fábrica → nominal fabricante
 * @param {Array<{size_label:string, measure_cm:number}>} input.measurements
 * @param {object} catalog
 */
export function analyzeFit(input, catalog = {}) {
  const warnings = [];
  const familyCode = input.familyCode || null;
  const shoeType = input.shoeType || "cerrado";
  const baseType = input.baseType || "individual";
  const methodCode = input.methodCode || "plantilla_interna";
  const nominalSystem = input.nominalSystem || "UNKNOWN";
  const manufacturerChart = input.manufacturerChart || null;
  const measurements = Array.isArray(input.measurements) ? input.measurements : [];
  const profiles = catalog.profiles || DEFAULT_PROFILES;
  const consistencyTolCm = catalog.consistencyTolCm ?? DEFAULT_CONSISTENCY_TOL_CM;
  const progressionCm = catalog.progressionCm ?? DEFAULT_PROGRESSION_CM;
  const referenceStatus = catalog.referenceStatus || "provisional";
  const familyHasEnoughRefs =
    catalog.familyHasEnoughRefs != null
      ? !!catalog.familyHasEnoughRefs
      : Array.isArray(catalog.shoeRows) && catalog.shoeRows.length > 0;
  const methodCompatible = catalog.methodCompatible !== false;

  if (familyCode === "apparel") {
    return {
      engine_id: ENGINE_ID,
      ok: false,
      auto_recommend: false,
      error: "La indumentaria queda fuera del analizador de calzado.",
      warnings: ["familia_apparel"],
      rows: [],
      nominal: null,
    };
  }

  if (!measurements.length) {
    return {
      engine_id: ENGINE_ID,
      ok: false,
      auto_recommend: false,
      error: "Ingresá al menos un talle con medida.",
      warnings: ["sin_mediciones"],
      rows: [],
      nominal: null,
    };
  }

  const sharedBase = baseType === "compartida";
  if (sharedBase) {
    warnings.push("base_compartida_manual");
  }

  if (!familyHasEnoughRefs) {
    warnings.push("familia_sin_referencias");
  }
  if (!methodCompatible) {
    warnings.push("metodo_incompatible");
  }

  const canAutoCompare = familyHasEnoughRefs && methodCompatible;
  const index = indexReferenceRows(canAutoCompare ? catalog.shoeRows || [] : []);
  const rows = [];
  const validDevs = [];
  let primaryFactoryLabel = null;

  for (let i = 0; i < measurements.length; i++) {
    const m = measurements[i];
    const parsed = parseSizeToken(m.size_label);
    const measureCm = Number(m.measure_cm);
    const row = {
      position: i + 1,
      size_label: parsed.ok ? parsed.label : String(m.size_label || ""),
      size_key: parsed.ok ? parsed.key : sizeKey(m.size_label),
      measure_cm: Number.isFinite(measureCm) ? round2(measureCm) : null,
      is_double: parsed.ok ? parsed.isDouble : false,
      ref_cm: null,
      ref_origin: null,
      dev_cm: null,
      row_status: "ok",
      profile_code: null,
      near_limit: false,
      candidate_profile: null,
      dimensional_offset: null,
    };

    if (!primaryFactoryLabel && parsed.ok) primaryFactoryLabel = parsed.label;

    if (!parsed.ok) {
      row.row_status = "talle_invalido";
      warnings.push(`talle_invalido:${m.size_label}`);
      rows.push(row);
      continue;
    }
    if (!Number.isFinite(measureCm) || measureCm < 5 || measureCm > 40) {
      row.row_status = "medida_invalida";
      warnings.push(`medida_invalida:${parsed.label}`);
      rows.push(row);
      continue;
    }

    if (sharedBase) {
      row.row_status = "skipped_shared";
      rows.push(row);
      continue;
    }

    if (!canAutoCompare) {
      row.row_status = methodCompatible ? "sin_referencia" : "metodo_incompatible";
      rows.push(row);
      continue;
    }

    const ref = lookupShoeRef(index, parsed);
    const expected = expectedNormalUsefulCm(parsed, shoeType);
    // V2: la ref de calce normal C sale del estándar (pie C + holgura), no del catálogo RPC viejo.
    if (expected) {
      row.ref_cm = expected.ref_cm;
      row.ref_origin = expected.origin;
    } else if (ref) {
      row.ref_cm = round2(ref.measure_cm);
      row.ref_origin = ref.origin;
    } else {
      row.row_status = "sin_referencia";
      warnings.push(`sin_referencia:${parsed.label}`);
      rows.push(row);
      continue;
    }

    row.dev_cm = round2(measureCm - row.ref_cm);
    if (row.dev_cm <= EXTREME_NEG_DEV_CM) {
      warnings.push(`desvio_extremo:${parsed.label}:${row.dev_cm}`);
    }
    if (row.ref_origin === "extrapolado") {
      row.row_status = "provisional";
      warnings.push(`ref_extrapolada:${parsed.label}`);
    } else {
      row.row_status = "ok";
    }

    const ranged = classifyUsefulMeasure(parsed.label, measureCm, shoeType);
    if (ranged?.precision_error) {
      warnings.push(`precision_invalida:${parsed.label}`);
      row.row_status = "medida_invalida";
      row.profile_code = null;
    } else if (ranged?.out_of_range) {
      warnings.push(`fuera_de_rango_v2:${parsed.label}`);
      row.profile_code = null;
      row.row_status = "fuera_de_rango";
      row.dimensional_offset = ranged.offset ?? null;
      row.candidate_profile = ranged.candidate_profile || null;
      row.near_limit = !!ranged.near_limit;
      if (ranged.candidate_profile) {
        warnings.push(`candidato_exterior:${parsed.label}:${ranged.candidate_profile}`);
      }
    } else {
      const profile = ranged || classifyDeviation(row.dev_cm, profiles);
      row.profile_code = profile?.code || null;
      row.dimensional_offset = ranged?.offset ?? null;
      row.near_limit = !!ranged?.near_limit;
      if (row.near_limit) {
        warnings.push(`cerca_limite:${parsed.label}:${row.profile_code}`);
      }
    }
    validDevs.push(row.dev_cm);
    rows.push(row);
  }

  if (validDevs.length >= 2) {
    const spread = Math.max(...validDevs) - Math.min(...validDevs);
    if (spread > consistencyTolCm) {
      warnings.push(`inconsistencia_medidas:${round2(spread)}`);
    }
  }

  const aggregateDev = median(validDevs);
  if (aggregateDev != null && aggregateDev <= EXTREME_NEG_DEV_CM) {
    warnings.push(`desvio_extremo_agregado:${aggregateDev}`);
  }

  const rowProfiles = rows.map((r) => r.profile_code).filter(Boolean);
  const majority = majorityProfileCode(rowProfiles);
  const hasOutOfRange = rows.some((r) => r.row_status === "fuera_de_rango");
  // Fuera de rango V2.2: sin perfil automático (revisión manual).
  let autoProfile = hasOutOfRange
    ? null
    : majority
      ? { code: majority, ...PROFILE_META[majority] }
      : aggregateDev != null
        ? classifyDeviation(aggregateDev, profiles)
        : null;
  const autoRecommend =
    !sharedBase &&
    canAutoCompare &&
    validDevs.length > 0 &&
    autoProfile != null &&
    !warnings.some((w) => w.startsWith("inconsistencia_medidas"));

  const requiresReview =
    sharedBase ||
    !canAutoCompare ||
    validDevs.length === 0 ||
    warnings.some(
      (w) =>
        w.startsWith("inconsistencia_medidas") ||
        w.startsWith("desvio_extremo") ||
        w.startsWith("fuera_de_rango_v2") ||
        w.startsWith("precision_invalida") ||
        w === "metodo_incompatible"
    ) ||
    rows.some(
      (r) =>
        r.row_status === "provisional" ||
        r.row_status === "sin_referencia" ||
        r.row_status === "fuera_de_rango" ||
        r.row_status === "medida_invalida"
    );
  // «provisional» del catálogo ya no fuerza revisión: las refs V2.2 teóricas son «calculado».
  // Cerca de límite = advertencia, no REVIEW manual (salvo fuera_de_rango).

  if (sharedBase || !canAutoCompare || validDevs.length === 0) {
    autoProfile = null;
  }

  const suggestedShift = autoProfile ? PROFILE_META[autoProfile.code].suggested_shift : null;
  const numberingPreview =
    autoProfile && suggestedShift != null
      ? rows
          .filter((r) => r.measure_cm != null && r.row_status !== "talle_invalido")
          .map((r) => {
            const parsed = parseSizeToken(r.size_label);
            if (!parsed.ok || parsed.isDouble) {
              return {
                original: r.size_label,
                suggested: null,
                note: parsed.isDouble ? "doble_revisar" : "no_numérico",
              };
            }
            return {
              original: r.size_label,
              suggested: String(parsed.primary + (suggestedShift || 0)),
              shift: suggestedShift,
            };
          })
      : [];

  const nominal = evaluateNominalReference(primaryFactoryLabel || "", nominalSystem, {
    manufacturerChart,
  });

  // Discrepancia nominal vs dimensional (p. ej. sandalia EUR 37 / 22,5 abierto).
  const dimensionalCodes = [...new Set(rows.map((r) => r.profile_code).filter(Boolean))];
  const hasDimensionalReview = rows.some((r) => r.row_status === "fuera_de_rango");
  let nominalDimensionalDiscrepancy = false;
  if (
    nominal.source !== "none" &&
    nominal.orientative_profile &&
    (hasDimensionalReview ||
      (dimensionalCodes.length > 0 && !dimensionalCodes.includes(nominal.orientative_profile)))
  ) {
    nominalDimensionalDiscrepancy = true;
    warnings.push(
      `discrepancia_nominal_dimensional:${nominal.orientative_profile}:${autoProfile?.code || "REVIEW"}`
    );
  }

  return {
    engine_id: ENGINE_ID,
    ok: true,
    auto_recommend: autoRecommend && !requiresReview ? true : !!autoProfile && !sharedBase,
    requires_review: requiresReview || nominalDimensionalDiscrepancy,
    family_code: familyCode,
    shoe_type: shoeType,
    base_type: baseType,
    method_code: methodCode,
    reference_status: familyHasEnoughRefs ? referenceStatus : "sin_referencia",
    aggregate_dev_cm: aggregateDev,
    progression_cm: progressionCm,
    consistency_tol_cm: consistencyTolCm,
    auto_profile_code: autoProfile?.code || null,
    auto_profile_label: autoProfile ? PROFILE_META[autoProfile.code].label : null,
    auto_suggested_shift: suggestedShift,
    // La corrección NUNCA se aplica sola; solo se muestra
    apply_correction: false,
    warnings: [...new Set(warnings)],
    rows,
    numbering_preview: numberingPreview,
    nominal,
    nominal_dimensional_discrepancy: nominalDimensionalDiscrepancy,
  };
}

/**
 * Casos de negocio V2.2 (base útil vs C). Holguras experimentales.
 */
export const BUSINESS_CASES = Object.freeze([
  {
    id: "case-36-chico",
    size_label: "36",
    measure_cm: 22.3,
    note: "Calce muy chico (rango A cerrado V2.2)",
    base_type: "individual",
    expect_profile_in: ["A"],
    expect_dev_cm: -1.4,
  },
  {
    id: "case-39-limite-inferior-a",
    size_label: "39",
    measure_cm: 24.0,
    note: "A en límite inferior cerrado (−2,5 talles exactos)",
    base_type: "individual",
    expect_profile_in: ["A"],
    expect_near_limit: true,
    expect_dev_cm: -1.7,
  },
  {
    id: "case-36-limite-inferior-a",
    size_label: "36",
    measure_cm: 22.0,
    note: "A en límite inferior cerrado (−2,5 talles exactos)",
    base_type: "individual",
    expect_profile_in: ["A"],
    expect_near_limit: true,
    expect_dev_cm: -1.7,
  },
  {
    id: "case-41-fuera-rango",
    size_label: "41",
    measure_cm: 24.5,
    note: "Bajo el rango A cerrado → revisión manual (V2.2)",
    base_type: "individual",
    expect_profile_in: [null],
    expect_provisional: true,
    expect_extreme_review: true,
    expect_out_of_range: true,
    expect_dev_cm: -2.5,
  },
  {
    id: "case-37-normal",
    size_label: "37",
    measure_cm: 24.3,
    note: "Calce normal cerrado (C, holgura 1,0)",
    base_type: "individual",
    expect_profile_in: ["C"],
    expect_dev_cm: 0,
  },
  {
    id: "case-37-abierto-normal",
    size_label: "37",
    measure_cm: 24.7,
    note: "Calce normal abierto (holgura 1,4)",
    base_type: "individual",
    shoe_type: "abierto",
    expect_profile_in: ["C"],
    expect_dev_cm: 0,
  },
  {
    id: "case-37-grande",
    size_label: "37",
    measure_cm: 25.0,
    note: "Calce grande cerrado → D (+1 FYL)",
    base_type: "individual",
    expect_profile_in: ["D"],
    expect_dev_cm: 0.7,
  },
  {
    id: "case-37-abierto-225-review",
    size_label: "37",
    measure_cm: 22.5,
    note: "Sandalia abierta 22,5 → REVIEW dimensional",
    base_type: "individual",
    shoe_type: "abierto",
    expect_profile_in: [null],
    expect_out_of_range: true,
  },
  {
    id: "case-36-sandalia-shared",
    size_label: "36",
    measure_cm: 24.7,
    note: "Sandalia de base compartida, calce grande",
    base_type: "compartida",
    expect_manual: true,
  },
]);

export function catalogFromFemaleSeed(overrides = {}) {
  const shoeType = overrides.shoeType || "cerrado";
  const { shoeType: _ignored, ...rest } = overrides;
  return {
    shoeRows: shoeType === "abierto" ? FEMALE_SHOE_SEED_OPEN : FEMALE_SHOE_SEED,
    profiles: DEFAULT_PROFILES,
    consistencyTolCm: DEFAULT_CONSISTENCY_TOL_CM,
    progressionCm: DEFAULT_PROGRESSION_CM,
    familyHasEnoughRefs: true,
    methodCompatible: true,
    referenceStatus: "provisional",
    ...rest,
  };
}

/**
 * Materializa las cuatro tablas dimensionales FYL (pie + bases + rangos) desde V2.2.
 * No escribe en size_charts; es la fuente para docs y Tablas maestras del admin.
 */
export function buildDimensionalMasterTables() {
  const sizes = [];
  for (let size = FIT_V2.size_min; size <= FIT_V2.size_max; size++) sizes.push(size);

  const foot = {};
  const usefulCenter = { cerrado: {}, abierto: {} };
  const ranges = { cerrado: {}, abierto: {} };
  const equivalenceVsC = {};

  for (const code of profileCodes()) {
    foot[code] = {};
    usefulCenter.cerrado[code] = {};
    usefulCenter.abierto[code] = {};
    equivalenceVsC[code] = PROFILE_OFFSETS[code];
    for (const size of sizes) {
      const pie = footLengthCm(size, code);
      foot[code][size] = pie;
      usefulCenter.cerrado[code][size] = round1(pie + FIT_V2.allowance_closed_cm);
      usefulCenter.abierto[code][size] = round1(pie + FIT_V2.allowance_open_cm);
    }
  }

  for (const shoeType of ["cerrado", "abierto"]) {
    const src = usefulRangesFor(shoeType);
    for (const size of sizes) {
      ranges[shoeType][size] = src[size];
    }
  }

  return Object.freeze({
    engine_id: ENGINE_ID,
    measure_kind: "largo_pie",
    keeps_factory_numbering: true,
    independent_of_ml_size_charts: true,
    tables: profileCodes().map((code) =>
      Object.freeze({
        code,
        ...PROFILE_META[code],
        dimensional_offset_vs_c: PROFILE_OFFSETS[code],
        foot_cm_by_size: foot[code],
        useful_center_closed_cm: usefulCenter.cerrado[code],
        useful_center_open_cm: usefulCenter.abierto[code],
      })
    ),
    foot_cm: Object.freeze(foot),
    useful_center_cm: Object.freeze(usefulCenter),
    classification_ranges_cm: Object.freeze(ranges),
    equivalence_vs_c: Object.freeze(equivalenceVsC),
    config: FIT_V2,
  });
}
