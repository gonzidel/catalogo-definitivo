// admin/fit-analyzer-engine.js — Motor de recomendación FYL (módulo talles/calces).
// Independiente del motor ML (mapFootToSizes). Solo clasifica; no publica en ML.
// Estándar comercial interno FYL V2 (2026-12-11): pie + holgura abierta/cerrada + rangos A–D.
// ML sigue con su propia regla (corrimiento solo hacia abajo; D = 0) hasta adopción explícita.

export const ENGINE_ID = "fitAnalyze@v2.1";

export const PROFILE_META = Object.freeze({
  A: { label: "Muy chico", classification: "muy_chico", suggested_shift: -2 },
  B: { label: "Chico", classification: "chico", suggested_shift: -1 },
  C: { label: "Normal", classification: "normal", suggested_shift: 0 },
  D: { label: "Grande", classification: "grande", suggested_shift: 1 },
});

/** Estándar FYL V2.1: holgura cerrado 1,0 cm (antes 0,7). Pie y abierto sin cambio. */
export const FIT_V2 = Object.freeze({
  reference_size: 37,
  progression_cm: 0.6667,
  foot_35_cm: 22.0,
  allowance_closed_cm: 1.0,
  allowance_open_cm: 1.4,
  classification_tol_cm: 0.3333,
  input_precision_cm: 0.1,
});

/**
 * Largo de pie (cm) por talle de fábrica y perfil.
 * C = calce normal (conserva talles de fábrica) = «Referencia orientativa FYL de largo de pie femenino».
 * No llamar a C «Tabla A»: en el admin A = Muy chico (−2). A/B/D se desplazan desde C.
 * Independiente de abierto/cerrado.
 */
export const FOOT_LENGTH_BY_PROFILE = Object.freeze({
  A: Object.freeze({ 33: 19.3, 34: 20.0, 35: 20.7, 36: 21.3, 37: 22.0, 38: 22.7, 39: 23.3, 40: 24.0, 41: 24.7, 42: 25.3 }),
  B: Object.freeze({ 33: 20.0, 34: 20.7, 35: 21.3, 36: 22.0, 37: 22.7, 38: 23.3, 39: 24.0, 40: 24.7, 41: 25.3, 42: 26.0 }),
  C: Object.freeze({ 33: 20.7, 34: 21.3, 35: 22.0, 36: 22.7, 37: 23.3, 38: 24.0, 39: 24.7, 40: 25.3, 41: 26.0, 42: 26.7 }),
  D: Object.freeze({ 33: 21.3, 34: 22.0, 35: 22.7, 36: 23.3, 37: 24.0, 38: 24.7, 39: 25.3, 40: 26.0, 41: 26.7, 42: 27.3 }),
});

/** Rangos de base útil medida (1 decimal, sin solapes) para clasificar A–D. V2.1 cerrado. */
export const USEFUL_RANGES_CLOSED = Object.freeze({
  33: { A: [20.0, 20.6], B: [20.7, 21.3], C: [21.4, 21.9], D: [22.0, 22.6] },
  34: { A: [20.7, 21.3], B: [21.4, 21.9], C: [22.0, 22.6], D: [22.7, 23.3] },
  35: { A: [21.4, 21.9], B: [22.0, 22.6], C: [22.7, 23.3], D: [23.4, 23.9] },
  36: { A: [22.0, 22.6], B: [22.7, 23.3], C: [23.4, 23.9], D: [24.0, 24.6] },
  37: { A: [22.7, 23.3], B: [23.4, 23.9], C: [24.0, 24.6], D: [24.7, 25.3] },
  38: { A: [23.4, 23.9], B: [24.0, 24.6], C: [24.7, 25.3], D: [25.4, 25.9] },
  39: { A: [24.0, 24.6], B: [24.7, 25.3], C: [25.4, 25.9], D: [26.0, 26.6] },
  40: { A: [24.7, 25.3], B: [25.4, 25.9], C: [26.0, 26.6], D: [26.7, 27.3] },
  41: { A: [25.4, 25.9], B: [26.0, 26.6], C: [26.7, 27.3], D: [27.4, 27.9] },
  42: { A: [26.0, 26.6], B: [26.7, 27.3], C: [27.4, 27.9], D: [28.0, 28.6] },
});

export const USEFUL_RANGES_OPEN = Object.freeze({
  33: { A: [20.4, 21.0], B: [21.1, 21.7], C: [21.8, 22.3], D: [22.4, 23.0] },
  34: { A: [21.1, 21.7], B: [21.8, 22.3], C: [22.4, 23.0], D: [23.1, 23.7] },
  35: { A: [21.8, 22.3], B: [22.4, 23.0], C: [23.1, 23.7], D: [23.8, 24.3] },
  36: { A: [22.4, 23.0], B: [23.1, 23.7], C: [23.8, 24.3], D: [24.4, 25.0] },
  37: { A: [23.1, 23.7], B: [23.8, 24.3], C: [24.4, 25.0], D: [25.1, 25.7] },
  38: { A: [23.8, 24.3], B: [24.4, 25.0], C: [25.1, 25.7], D: [25.8, 26.3] },
  39: { A: [24.4, 25.0], B: [25.1, 25.7], C: [25.8, 26.3], D: [26.4, 27.0] },
  40: { A: [25.1, 25.7], B: [25.8, 26.3], C: [26.4, 27.0], D: [27.1, 27.7] },
  41: { A: [25.8, 26.3], B: [26.4, 27.0], C: [27.1, 27.7], D: [27.8, 28.3] },
  42: { A: [26.4, 27.0], B: [27.1, 27.7], C: [27.8, 28.3], D: [28.4, 29.0] },
});

/**
 * Bandas relativas a la base C (compat). V2 clasifica por rangos absolutos por talle.
 * A ≤ -1,0 | B (-1,0,-0,35] approx | C ±0,3333 | D ≥ +0,35
 */
export const DEFAULT_PROFILES = Object.freeze([
  { code: "A", ...PROFILE_META.A, dev_min_cm: null, dev_max_cm: -1.0 },
  { code: "B", ...PROFILE_META.B, dev_min_cm: -1.0, dev_max_cm: -0.35 },
  { code: "C", ...PROFILE_META.C, dev_min_cm: -0.35, dev_max_cm: 0.35 },
  { code: "D", ...PROFILE_META.D, dev_min_cm: 0.35, dev_max_cm: null },
]);

/** Desvíos ≤ -1,75 cm exigen revisión adicional (magnitud extrema). */
export const EXTREME_NEG_DEV_CM = -1.75;

export const DEFAULT_CONSISTENCY_TOL_CM = 0.8;
export const DEFAULT_PROGRESSION_CM = FIT_V2.progression_cm;

function seedFromUseful(map, measuredSize = 37) {
  return Object.freeze(
    Object.entries(map).map(([size_label, measure_cm]) => ({
      size_label: String(size_label),
      measure_cm,
      origin: Number(size_label) === measuredSize ? "medido" : "extrapolado",
    }))
  );
}

/** Base útil esperada calce normal C — cerrado (pie C + 1,0). V2.1 */
export const FEMALE_SHOE_SEED = seedFromUseful({
  33: 21.7, 34: 22.3, 35: 23.0, 36: 23.7, 37: 24.3, 38: 25.0, 39: 25.7, 40: 26.3, 41: 27.0, 42: 27.7,
});

/** Base útil esperada calce normal C — abierto (pie C + 1,4). */
export const FEMALE_SHOE_SEED_OPEN = seedFromUseful({
  33: 22.1, 34: 22.7, 35: 23.4, 36: 24.1, 37: 24.7, 38: 25.4, 39: 26.1, 40: 26.7, 41: 27.4, 42: 28.1,
});

export function allowanceForShoeType(shoeType) {
  return shoeType === "abierto" ? FIT_V2.allowance_open_cm : FIT_V2.allowance_closed_cm;
}

export function usefulRangesFor(shoeType) {
  return shoeType === "abierto" ? USEFUL_RANGES_OPEN : USEFUL_RANGES_CLOSED;
}

/** Clasifica una medida de base útil (cm) según talle de fábrica y abierto/cerrado. */
export function classifyUsefulMeasure(sizeLabel, measureCm, shoeType = "cerrado") {
  const parsed = parseSizeToken(sizeLabel);
  if (!parsed.ok || !Number.isFinite(measureCm) || parsed.isDouble) return null;
  const size = Math.round(parsed.primary);
  const ranges = usefulRangesFor(shoeType)[size];
  if (!ranges) return null;
  const value = round2(measureCm);
  for (const code of ["A", "B", "C", "D"]) {
    const [min, max] = ranges[code];
    if (value >= min && value <= max) return { code, ...PROFILE_META[code], size, range: [min, max] };
  }
  // Fuera de rangos: sin perfil automático (revisión manual). V2.1.
  if (value < ranges.A[0] || value > ranges.D[1]) {
    return { code: null, size, out_of_range: true, range: value < ranges.A[0] ? ranges.A : ranges.D };
  }
  return null;
}

function expectedNormalUsefulCm(parsed, shoeType) {
  const allow = allowanceForShoeType(shoeType);
  if (!parsed?.ok) return null;
  if (parsed.isDouble) {
    const a = FOOT_LENGTH_BY_PROFILE.C[parsed.parts[0]];
    const b = FOOT_LENGTH_BY_PROFILE.C[parsed.parts[1]];
    if (a == null || b == null) return null;
    return {
      ref_cm: round2((a + b) / 2 + allow),
      origin: "extrapolado",
    };
  }
  const foot = FOOT_LENGTH_BY_PROFILE.C[Math.round(parsed.primary)];
  if (foot == null) return null;
  return {
    ref_cm: round2(foot + allow),
    origin: Math.round(parsed.primary) === FIT_V2.reference_size ? "medido" : "extrapolado",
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

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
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
    // punto medio numérico entre talles vecinos si faltan exactos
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

export function classifyDeviation(devCm, profiles = DEFAULT_PROFILES) {
  if (devCm == null || !Number.isFinite(devCm)) return null;
  const byCode = Object.fromEntries((profiles || []).map((p) => [p.code, p]));
  const A = byCode.A || DEFAULT_PROFILES[0];
  const B = byCode.B || DEFAULT_PROFILES[1];
  const C = byCode.C || DEFAULT_PROFILES[2];
  const D = byCode.D || DEFAULT_PROFILES[3];

  // Compat V2 relativa a base C (±0,3333 aprox. en bordes de perfil).
  if (devCm <= (A.dev_max_cm ?? -1.0)) {
    return { code: "A", ...PROFILE_META.A, band: A };
  }
  if (devCm > (B.dev_min_cm ?? -1.0) && devCm <= (B.dev_max_cm ?? -0.35)) {
    return { code: "B", ...PROFILE_META.B, band: B };
  }
  if (devCm > (C.dev_min_cm ?? -0.35) && devCm < (C.dev_max_cm ?? 0.35)) {
    return { code: "C", ...PROFILE_META.C, band: C };
  }
  if (devCm >= (D.dev_min_cm ?? 0.35)) {
    return { code: "D", ...PROFILE_META.D, band: D };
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
 * @param {Array<{size_label:string, measure_cm:number}>} input.measurements
 * @param {object} catalog
 * @param {Array} catalog.shoeRows - filas de referencia shoe compatibles
 * @param {Array} [catalog.profiles]
 * @param {number} [catalog.consistencyTolCm]
 * @param {number} [catalog.progressionCm]
 * @param {boolean} [catalog.familyHasEnoughRefs]
 * @param {string} [catalog.referenceStatus] provisional|calibrated
 */
export function analyzeFit(input, catalog = {}) {
  const warnings = [];
  const familyCode = input.familyCode || null;
  const shoeType = input.shoeType || "cerrado";
  const baseType = input.baseType || "individual";
  const methodCode = input.methodCode || "plantilla_interna";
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
    };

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
    if (ranged?.out_of_range) {
      warnings.push(`fuera_de_rango_v2:${parsed.label}`);
      row.profile_code = null;
      row.row_status = "fuera_de_rango";
    } else {
      const profile = ranged || classifyDeviation(row.dev_cm, profiles);
      row.profile_code = profile?.code || null;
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
  // Fuera de rango V2.1: sin perfil automático (revisión manual).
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

  // Inconsistencias, extremos, refs extrapoladas o método incompatible → revisión
  const requiresReview =
    sharedBase ||
    !canAutoCompare ||
    validDevs.length === 0 ||
    warnings.some(
      (w) =>
        w.startsWith("inconsistencia_medidas") ||
        w.startsWith("desvio_extremo") ||
        w.startsWith("fuera_de_rango_v2") ||
        w === "metodo_incompatible"
    ) ||
    rows.some(
      (r) =>
        r.row_status === "provisional" ||
        r.row_status === "sin_referencia" ||
        r.row_status === "fuera_de_rango"
    ) ||
    referenceStatus === "provisional";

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

  return {
    engine_id: ENGINE_ID,
    ok: true,
    auto_recommend: autoRecommend && !requiresReview ? true : !!autoProfile && !sharedBase,
    requires_review: requiresReview,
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
  };
}

/**
 * Casos de negocio V2 (base útil cerrada vs C). Holguras pendientes de más productos.
 */
export const BUSINESS_CASES = Object.freeze([
  {
    id: "case-36-chico",
    size_label: "36",
    measure_cm: 22.3,
    note: "Calce muy chico (rango A cerrado V2.1)",
    base_type: "individual",
    expect_profile_in: ["A"],
    expect_dev_cm: -1.4,
  },
  {
    id: "case-39-chico",
    size_label: "39",
    measure_cm: 24.3,
    note: "Calce muy chico (rango A cerrado V2.1)",
    base_type: "individual",
    expect_profile_in: ["A"],
    expect_dev_cm: -1.4,
  },
  {
    id: "case-41-fuera-rango",
    size_label: "41",
    measure_cm: 24.5,
    note: "Bajo el rango A cerrado → revisión manual (V2.1)",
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
