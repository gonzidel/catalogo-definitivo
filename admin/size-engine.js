/**
 * GENERADO por scripts/sync-size-engine.mjs — no editar a mano.
 * Fuente: supabase/functions/_shared/size-engine.js
 */
/**
 * Motor de talles ML (canónico). Comportamiento congelado: mapFootToSizes / footLengthCm.
 * algorithm_id: mapFootToSizes@v1
 * Usado por Edge (re-export desde meli-publish/copy.ts) y por admin (copia generada).
 * GENERADO/FUENTE: este archivo es la fuente; admin/size-engine.js se sincroniza con scripts/sync-size-engine.mjs
 */

export const SIZE_ENGINE_ALGORITHM_ID = "mapFootToSizes@v1";

/** @param {string} measureType @param {number} measureCm @param {number} insoleToFootCm */
export function footLengthCm(measureType, measureCm, insoleToFootCm) {
  const off = measureType === "largo_plantilla" ? insoleToFootCm : 0;
  return Math.round((Number(measureCm) - off) * 10) / 10;
}

/**
 * @typedef {{ label: string, cm: number }} FootMapRow
 * @typedef {{
 *   ok: true,
 *   sizeMap: Record<string, number>,
 *   footRows: Array<{ label: string, cm: number }>,
 *   shift: number,
 *   rawShift: number,
 *   maxDeviation: number,
 * } | { ok: false, error: string }} FootMapResult
 */

/**
 * Talle de ML = pie calculado; un solo corrimiento (mediana) por tabla; solo hacia abajo.
 * @param {FootMapRow[]} rows
 * @param {string} measureType
 * @param {number} allowanceCm
 * @param {Array<{ size: number, foot_cm: number }>} standard
 * @returns {FootMapResult}
 */
export function mapFootToSizes(rows, measureType, allowanceCm, standard) {
  if (!rows.length) return { ok: false, error: "tabla_vacia" };
  const off = measureType === "largo_plantilla" ? allowanceCm : 0;
  const parsed = [];
  for (const r of rows) {
    const label = String(r.label).trim();
    if (!/^\d{1,2}$/.test(label)) return { ok: false, error: `talle_no_numerico:${label}` };
    const foot = Math.round((Number(r.cm) - off) * 10) / 10;
    if (!(foot > 0)) return { ok: false, error: `largo_de_pie_invalido:${label}` };
    let best = null;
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
  const rawShift = Math.round(median);
  const shift = Math.min(rawShift, 0);
  const sizeMap = {};
  const seen = new Set();
  const footRows = [];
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

/**
 * Canonical string for table_content_hash (must match SQL fn_size_chart_table_content_canonical).
 * @param {{ measureType: string, footAllowanceCm: number|null|undefined, rows: Array<{ label: string, cm: number|null|undefined }> }} input
 */
export function tableContentCanonical(input) {
  const allowance =
    input.footAllowanceCm == null || input.footAllowanceCm === ""
      ? "null"
      : Number(input.footAllowanceCm).toFixed(1);
  const rows = (input.rows || [])
    .map((r) => {
      const key = String(r.label)
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "")
        .replace(/,/g, ".");
      const cm = r.cm == null || r.cm === "" ? "null" : Number(r.cm).toFixed(2);
      return `${key}=${cm}`;
    })
    .sort();
  return `v1|${input.measureType}|allowance:${allowance}|rows:${rows.join(",")}`;
}

/**
 * @param {string} tableCanonical
 * @param {number} effectiveAllowanceCm
 * @param {string} referenceFingerprint
 * @param {string} [algorithmId]
 */
export function guideContentCanonical(
  tableCanonical,
  effectiveAllowanceCm,
  referenceFingerprint,
  algorithmId = SIZE_ENGINE_ALGORITHM_ID,
) {
  return `v1|algo:${algorithmId}|eff_allowance:${Number(effectiveAllowanceCm).toFixed(1)}|ref:${referenceFingerprint}|table:${tableCanonical}`;
}

/**
 * @param {Array<{ size: number, foot_cm: number }>} standard
 */
export function referenceFingerprintCanonical(standard) {
  const parts = (standard || [])
    .map((s) => `${Number(s.size)}=${Number(s.foot_cm).toFixed(1)}`)
    .sort((a, b) => Number(a.split("=")[0]) - Number(b.split("=")[0]));
  return parts.join(",");
}
