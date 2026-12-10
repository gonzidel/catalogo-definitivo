// admin/fit-guide-ml-chart.js — Borrador de tabla ML a partir de la curva de la Guía de calce.
// Puro (sin DOM ni Supabase). Solo el talle medido lleva medida; el resto queda vacío (borrador).
import {
  MAX_NAME_LENGTH,
  formatCm,
  mlSizeNotice,
  normalizeSizeLabel,
  previewMlSizes,
  sizeKey,
  validateChartForm,
} from "./size-charts-core.js?v=m260607";

/**
 * Corrimiento con el que Mercado Libre publica cada perfil de calce FYL (NEGOCIO CONFIRMADO 2026-10-28/29:
 * un único corrimiento por tabla, solo hacia abajo). El perfil D (calza grande) conserva los números marcados.
 * El perfil no se envía a ML: el corrimiento sale de las medidas de la tabla (mapFootToSizes).
 */
export const PROFILE_ML_SHIFT = Object.freeze({ A: -2, B: -1, C: 0, D: 0 });

/** Cómo publicaría ML una tabla (mismo cálculo que meli-chart / mapFootToSizes@v1). */
export function previewChartForMl(chartDetail, allowanceCm, standard) {
  const rows = (chartDetail?.rows || []).map((row) => ({ label: row.size_label, cm: row.measure_cm }));
  return previewMlSizes(rows, chartDetail?.measure_type, allowanceCm, standard);
}

/**
 * Compara el corrimiento que publicaría ML con el que corresponde al perfil FYL del producto.
 * @returns {{ status: "match"|"mismatch"|"no_profile"|"error", shift: number|null, expectedShift: number|null,
 *   examples: string, text: string }}
 */
export function compareProfileWithPreview(preview, profileCode) {
  const expected = PROFILE_ML_SHIFT[profileCode] ?? null;
  if (!preview) return { status: "unknown", shift: null, expectedShift: expected, examples: "", text: "" };
  if (!preview.ok) {
    const notice = mlSizeNotice(preview);
    return {
      status: "error",
      shift: null,
      expectedShift: expected,
      examples: "",
      text: notice?.text || "No se puede calcular cómo publica Mercado Libre esta tabla.",
    };
  }
  const examples = preview.rows
    .slice(0, 3)
    .map((row) => `${row.label} → ${row.mlSize}`)
    .join(", ");
  const published =
    preview.shift === 0
      ? "Publica en Mercado Libre con el mismo número"
      : `Publica en Mercado Libre corrido ${preview.shift} (${examples}${preview.rows.length > 3 ? "…" : ""})`;
  if (expected == null) {
    return { status: "no_profile", shift: preview.shift, expectedShift: null, examples, text: `${published}.` };
  }
  if (preview.shift === expected) {
    return {
      status: "match",
      shift: preview.shift,
      expectedShift: expected,
      examples,
      text: `${published}: coincide con el perfil ${profileCodeLabel(profileCode)}.`,
    };
  }
  return {
    status: "mismatch",
    shift: preview.shift,
    expectedShift: expected,
    examples,
    text: `${published}, pero el perfil ${profileCodeLabel(profileCode)} corresponde a corrimiento ${expected}. Revisá las medidas o el perfil.`,
  };
}

/** Las tablas que coinciden con el perfil van primero; el resto conserva su orden. */
export function sortMatchesByProfile(matches, profileCode) {
  const rank = (match) => {
    const status = compareProfileWithPreview(match?.preview, profileCode).status;
    return status === "match" ? 0 : status === "mismatch" ? 2 : 1;
  };
  return [...(matches || [])]
    .map((match, index) => ({ match, index, rank: rank(match) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ match }) => match);
}

function profileCodeLabel(code) {
  return String(code || "").toUpperCase();
}

const METHOD_TO_MEASURE_TYPE = Object.freeze({
  plantilla_interna: "largo_plantilla",
});

/** Tipo de medida de la tabla ML según el método de medición del analizador. */
export function measureTypeForMethod(methodCode) {
  return METHOD_TO_MEASURE_TYPE[methodCode] || "largo_plantilla";
}

/** Claves normalizadas (orden estable) de un conjunto de talles. */
export function sizeKeySet(labels) {
  return [...new Set((labels || []).map((label) => sizeKey(label)).filter(Boolean))].sort();
}

/**
 * Prefiltro con el listado (sin leer filas): solo tablas asignables del mismo tipo de medida
 * y con la misma cantidad de talles que el producto. Evita leer todas las tablas.
 * @param {Array<object>} overview resultado de rpc_admin_size_charts_overview
 */
export function prefilterCompatibleCharts(overview, { sizeCount, methodCode }) {
  const measureType = measureTypeForMethod(methodCode);
  return (overview || []).filter(
    (chart) =>
      chart &&
      chart.id &&
      !chart.archived_at &&
      chart.is_complete === true &&
      chart.measure_type === measureType &&
      Number(chart.rows_count) === sizeCount
  );
}

/** true si los talles de la tabla (rows[].size_label) son exactamente los del producto. */
export function chartMatchesSizes(chartDetail, productSizes) {
  const wanted = sizeKeySet(productSizes);
  if (!wanted.length || !chartDetail || chartDetail.archived_at) return false;
  const rows = Array.isArray(chartDetail.rows) ? chartDetail.rows : [];
  if (!rows.length || rows.some((row) => row.measure_cm == null)) return false;
  const have = sizeKeySet(rows.map((row) => row.size_label));
  return have.length === wanted.length && have.every((key, index) => key === wanted[index]);
}

/** Nombre sugerido (máx. 80); `attempt` > 1 agrega sufijo para evitar NAME_TAKEN. */
export function suggestChartName(productName, attempt = 1) {
  const base = String(productName || "Producto").replace(/\s+/g, " ").trim() || "Producto";
  const suffix = attempt > 1 ? ` (${attempt})` : "";
  const tag = " · guía ML";
  const room = MAX_NAME_LENGTH - tag.length - suffix.length;
  return `${base.slice(0, Math.max(1, room))}${tag}${suffix}`;
}

/**
 * @param {{
 *   productName: string,
 *   methodCode: string,
 *   curveRows: Array<{ factory_size: string, commercial_size: string }>,
 *   measuredFactorySize: string,
 *   measureCm: number|null,
 *   attempt?: number,
 * }} input
 * @returns {{ ok: true, payload: object, isComplete: boolean, measuredCommercial: string|null }
 *   | { ok: false, errors: string[] }}
 */
export function buildMlChartDraft({
  productName,
  methodCode,
  curveRows,
  measuredFactorySize,
  measureCm,
  attempt = 1,
}) {
  const rows = Array.isArray(curveRows) ? curveRows : [];
  if (!rows.length) return { ok: false, errors: ["Ingresá la curva de talles para armar la tabla."] };

  const measuredKey = sizeKey(measuredFactorySize);
  let measuredCommercial = null;
  const formRows = rows.map((row) => {
    const isMeasured =
      measureCm != null && measuredKey && sizeKey(row.factory_size) === measuredKey;
    if (isMeasured) measuredCommercial = normalizeSizeLabel(row.commercial_size);
    return {
      size_label: normalizeSizeLabel(row.commercial_size),
      measure_text: isMeasured ? formatCm(measureCm) : "",
    };
  });

  const validated = validateChartForm({
    name: suggestChartName(productName, attempt),
    measureType: measureTypeForMethod(methodCode),
    notes: "Borrador creado desde la Guía de calce. Solo el talle medido tiene medida; completá el resto.",
    rows: formRows,
  });
  if (!validated.ok) return validated;
  return {
    ok: true,
    payload: validated.payload,
    isComplete: validated.isComplete,
    measuredCommercial,
  };
}
