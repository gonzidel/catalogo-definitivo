// admin/fit-rollout-flags.js — Flags de cutover Fases 4–5.
// Mantener commercial_corrected restringida para uso general.
// Modo prueba local (no global): ?fit_commercial_test=1 o localStorage fyl_fit_commercial_test=1

/** Asignación de calce a productos existentes (perfil/familia/keep_original). */
export const FIT_ASSIGNMENT_ENABLED = true;

/**
 * Corrección comercial (shift de numeración) para uso general.
 * false = empleados no la usan. No cambiar a true hasta validaciones cerradas.
 */
export const FIT_COMMERCIAL_CORRECTION_ENABLED = false;

const TEST_STORAGE_KEY = "fyl_fit_commercial_test";
const TEST_QUERY_PARAM = "fit_commercial_test";

function readQueryFlag() {
  try {
    const params = new URLSearchParams(window.location.search || "");
    const raw = params.get(TEST_QUERY_PARAM);
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
  } catch {
    /* ignore */
  }
  return null;
}

/** Activa o desactiva el modo prueba en este navegador (no afecta a otros usuarios). */
export function setFitCommercialTestMode(enabled) {
  try {
    if (enabled) localStorage.setItem(TEST_STORAGE_KEY, "1");
    else localStorage.removeItem(TEST_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  return isFitCommercialTestMode();
}

export function isFitCommercialTestMode() {
  const fromQuery = readQueryFlag();
  if (fromQuery === true) {
    try {
      localStorage.setItem(TEST_STORAGE_KEY, "1");
    } catch {
      /* ignore */
    }
    return true;
  }
  if (fromQuery === false) {
    try {
      localStorage.removeItem(TEST_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    return false;
  }
  try {
    return localStorage.getItem(TEST_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * true si la corrección comercial está permitida en esta sesión:
 * flag global O modo prueba restringido del navegador.
 */
export function commercialCorrectionAllowed() {
  return FIT_COMMERCIAL_CORRECTION_ENABLED === true || isFitCommercialTestMode();
}

export function commercialCorrectionSource() {
  if (FIT_COMMERCIAL_CORRECTION_ENABLED === true) return "global";
  if (isFitCommercialTestMode()) return "test";
  return "off";
}
