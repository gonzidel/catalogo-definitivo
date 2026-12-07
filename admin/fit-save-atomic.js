// admin/fit-save-atomic.js — Orquestación del guardado atómico de calce + equivalencias.
// Si falla el bundle con numeración comercial corregida, el producto no puede quedar operativo.

/**
 * @param {object} deps
 * @param {() => Promise<object>} deps.saveBundle
 * @param {(status: string) => Promise<void>} deps.demoteProductStatus
 * @param {() => Promise<object|null>} [deps.probeLabels]
 */
export async function finalizeFitBundleOrDemote({
  productId,
  numberingPolicy,
  labels,
  assignment,
  saveBundle,
  demoteProductStatus,
  probeLabels = null,
}) {
  const requireComplete = numberingPolicy === "commercial_corrected";
  if (!productId) {
    return { ok: false, demoted: false, error: "product_id requerido" };
  }

  // Preferencia de seguridad: commercial_corrected siempre parte de draft.
  // Si se interrumpe la conexión antes/durante el bundle, no queda operativo.
  if (requireComplete) {
    try {
      await demoteProductStatus("draft");
    } catch (draftError) {
      return {
        ok: false,
        demoted: false,
        error:
          draftError?.message ||
          "No se pudo forzar borrador antes del bundle; abortado por seguridad.",
        cause: draftError,
      };
    }
  }

  if (requireComplete && (!Array.isArray(labels) || labels.length === 0)) {
    return {
      ok: false,
      demoted: true,
      error:
        "Numeración comercial corregida sin equivalencias: el producto quedó en borrador (no operativo).",
    };
  }

  try {
    const result = await saveBundle({
      product_id: productId,
      numbering_policy: numberingPolicy,
      require_complete: requireComplete,
      labels: labels || [],
      assignment: assignment || {},
    });
    return { ok: true, demoted: false, result };
  } catch (error) {
    if (requireComplete) {
      await demoteProductStatus("draft");
      // Verificación opcional post-fallo (tests / diagnóstico)
      if (typeof probeLabels === "function") {
        try {
          await probeLabels();
        } catch {
          /* ignore */
        }
      }
      return {
        ok: false,
        demoted: true,
        error:
          error?.message ||
          "Falló el guardado atómico de equivalencias; producto en borrador para evitar inconsistencia.",
        cause: error,
      };
    }
    return {
      ok: false,
      demoted: false,
      error: error?.message || "No se pudo guardar calce FYL",
      cause: error,
    };
  }
}
