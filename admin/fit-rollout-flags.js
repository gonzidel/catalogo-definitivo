// admin/fit-rollout-flags.js — Flags de cutover Fases 4–5.
// Mantener commercial_corrected restringida hasta smoke autenticado + Zebra física OK.

/** Asignación de calce a productos existentes (perfil/familia/keep_original). */
export const FIT_ASSIGNMENT_ENABLED = true;

/**
 * Corrección comercial (shift de numeración) para uso general.
 * false = visible solo como bloqueada / no aplicable desde ficha ni masiva.
 * Habilitar tras: smoke autenticado + impresión Zebra verificada.
 */
export const FIT_COMMERCIAL_CORRECTION_ENABLED = false;

export function commercialCorrectionAllowed() {
  return FIT_COMMERCIAL_CORRECTION_ENABLED === true;
}
