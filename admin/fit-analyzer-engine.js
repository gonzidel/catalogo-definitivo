// admin/fit-analyzer-engine.js — Motor de recomendación FYL (módulo talles/calces).
// Independiente del motor ML (mapFootToSizes). Solo clasifica; no corrige numeración.
// Compara medida física vs referencia física de calzado normal del mismo método/tipo.

export const ENGINE_ID = "fitAnalyze@v1";

export const PROFILE_META = Object.freeze({
  A: { label: "Muy chico", classification: "muy_chico", suggested_shift: -2 },
  B: { label: "Chico", classification: "chico", suggested_shift: -1 },
  C: { label: "Normal", classification: "normal", suggested_shift: 0 },
  D: { label: "Grande", classification: "grande", suggested_shift: 0 },
});

/**
 * Bandas provisionales (cm). Pendientes de calibración.
 * A ≤ -1,05 | B (-1,05,-0,35] | C (-0,35,+0,35) | D ≥ +0,35
 * Correcciones sugeridas: -2, -1, 0, 0 (nunca automáticas).
 */
export const DEFAULT_PROFILES = Object.freeze([
  { code: "A", ...PROFILE_META.A, dev_min_cm: null, dev_max_cm: -1.05 },
  { code: "B", ...PROFILE_META.B, dev_min_cm: -1.05, dev_max_cm: -0.35 },
  { code: "C", ...PROFILE_META.C, dev_min_cm: -0.35, dev_max_cm: 0.35 },
  { code: "D", ...PROFILE_META.D, dev_min_cm: 0.35, dev_max_cm: null },
]);

/** Desvíos ≤ -1,75 cm exigen revisión adicional (magnitud extrema). */
export const EXTREME_NEG_DEV_CM = -1.75;

export const DEFAULT_CONSISTENCY_TOL_CM = 0.8;
export const DEFAULT_PROGRESSION_CM = 0.7;

/** Semilla experimental femenina: 37 normal = 24,0 cm; +0,7 cm/talle. */
export const FEMALE_SHOE_SEED = Object.freeze([
  { size_label: "33", measure_cm: 21.2, origin: "extrapolado" },
  { size_label: "34", measure_cm: 21.9, origin: "extrapolado" },
  { size_label: "35", measure_cm: 22.6, origin: "extrapolado" },
  { size_label: "36", measure_cm: 23.3, origin: "extrapolado" },
  { size_label: "37", measure_cm: 24.0, origin: "medido" },
  { size_label: "38", measure_cm: 24.7, origin: "extrapolado" },
  { size_label: "39", measure_cm: 25.4, origin: "extrapolado" },
  { size_label: "40", measure_cm: 26.1, origin: "extrapolado" },
  { size_label: "41", measure_cm: 26.8, origin: "extrapolado" },
  { size_label: "42", measure_cm: 27.5, origin: "extrapolado" },
  { size_label: "43", measure_cm: 28.2, origin: "extrapolado" },
]);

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
  const effectiveShift =
    profile === "D" || validPolicy === "keep_original" || validPolicy === "shared_base"
      ? 0
      : requestedShift;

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

  // A: ≤ -1.05
  if (devCm <= (A.dev_max_cm ?? -1.05)) {
    return { code: "A", ...PROFILE_META.A, band: A };
  }
  // B: > -1.05 y ≤ -0.35
  if (devCm > (B.dev_min_cm ?? -1.05) && devCm <= (B.dev_max_cm ?? -0.35)) {
    return { code: "B", ...PROFILE_META.B, band: B };
  }
  // C: > -0.35 y < +0.35
  if (devCm > (C.dev_min_cm ?? -0.35) && devCm < (C.dev_max_cm ?? 0.35)) {
    return { code: "C", ...PROFILE_META.C, band: C };
  }
  // D: ≥ +0.35
  if (devCm >= (D.dev_min_cm ?? 0.35)) {
    return { code: "D", ...PROFILE_META.D, band: D };
  }
  return null;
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
    if (!ref) {
      row.row_status = "sin_referencia";
      warnings.push(`sin_referencia:${parsed.label}`);
      rows.push(row);
      continue;
    }

    row.ref_cm = round2(ref.measure_cm);
    row.ref_origin = ref.origin;
    row.dev_cm = round2(measureCm - ref.measure_cm);
    if (row.dev_cm <= EXTREME_NEG_DEV_CM) {
      warnings.push(`desvio_extremo:${parsed.label}:${row.dev_cm}`);
    }
    if (ref.origin === "extrapolado") {
      row.row_status = "provisional";
      warnings.push(`ref_extrapolada:${parsed.label}`);
    } else {
      row.row_status = "ok";
    }
    const profile = classifyDeviation(row.dev_cm, profiles);
    row.profile_code = profile?.code || null;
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

  let autoProfile = aggregateDev != null ? classifyDeviation(aggregateDev, profiles) : null;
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
        w === "metodo_incompatible"
    ) ||
    rows.some((r) => r.row_status === "provisional" || r.row_status === "sin_referencia") ||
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
 * Casos de negocio (refs experimentales plantilla/cerrado; no calibrados).
 * Con bandas nuevas: -1,3 y -1,4 → A; -2,3 → A + revisión extrema; 0 → C.
 */
export const BUSINESS_CASES = Object.freeze([
  {
    id: "case-36-chico",
    size_label: "36",
    measure_cm: 22.0,
    note: "Calce chico",
    base_type: "individual",
    expect_profile_in: ["A"],
    expect_dev_cm: -1.3,
  },
  {
    id: "case-39-chico",
    size_label: "39",
    measure_cm: 24.0,
    note: "Calce chico",
    base_type: "individual",
    expect_profile_in: ["A"],
    expect_dev_cm: -1.4,
  },
  {
    id: "case-41-chico-prov",
    size_label: "41",
    measure_cm: 24.5,
    note: "Calce chico (ref extrapolada)",
    base_type: "individual",
    expect_profile_in: ["A"],
    expect_provisional: true,
    expect_extreme_review: true,
    expect_dev_cm: -2.3,
  },
  {
    id: "case-37-normal",
    size_label: "37",
    measure_cm: 24.0,
    note: "Zapatilla de calce normal",
    base_type: "individual",
    expect_profile_in: ["C"],
    expect_dev_cm: 0,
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
  return {
    shoeRows: FEMALE_SHOE_SEED,
    profiles: DEFAULT_PROFILES,
    consistencyTolCm: DEFAULT_CONSISTENCY_TOL_CM,
    progressionCm: DEFAULT_PROGRESSION_CM,
    familyHasEnoughRefs: true,
    methodCompatible: true,
    referenceStatus: "provisional",
    ...overrides,
  };
}
