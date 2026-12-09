// admin/fit-guide-ml-chart.js — Borrador de tabla ML a partir de la curva de la Guía de calce.
// Puro (sin DOM ni Supabase). Solo el talle medido lleva medida; el resto queda vacío (borrador).
import {
  MAX_NAME_LENGTH,
  formatCm,
  normalizeSizeLabel,
  sizeKey,
  validateChartForm,
} from "./size-charts-core.js?v=m260607";

const METHOD_TO_MEASURE_TYPE = Object.freeze({
  plantilla_interna: "largo_plantilla",
});

/** Tipo de medida de la tabla ML según el método de medición del analizador. */
export function measureTypeForMethod(methodCode) {
  return METHOD_TO_MEASURE_TYPE[methodCode] || "largo_plantilla";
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
