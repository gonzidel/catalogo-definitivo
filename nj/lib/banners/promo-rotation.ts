/** Cada cuánto rotan de lugar las tarjetas del banner de Ofertas. */
export const PROMO_BANNER_ROTATE_MS = 6 * 60 * 60 * 1000;
/** Argentina está a UTC−3. Así el corte cae a las 0, 6, 12 y 18. */
const ART_OFFSET_MS = 3 * 60 * 60 * 1000;

/**
 * Rota la lista un puesto por cada ventana cumplida.
 * Misma hora y misma lista → mismo orden para todas las clientas.
 * Con una sola tarjeta no hay nada que esconder.
 */
export function rotateByTimeWindow<T>(
  items: readonly T[],
  nowMs: number,
  windowMs = PROMO_BANNER_ROTATE_MS
): T[] {
  const count = items.length;
  if (count <= 1) return [...items];
  if (!Number.isFinite(nowMs) || !Number.isFinite(windowMs) || windowMs <= 0) {
    return [...items];
  }
  const shift = Math.floor(nowMs / windowMs) % count;
  if (shift === 0) return [...items];
  return [...items.slice(shift), ...items.slice(0, shift)];
}

/** Milisegundos hasta el próximo cambio de ventana. */
export function msUntilNextRotation(nowMs: number, windowMs = PROMO_BANNER_ROTATE_MS): number {
  if (!Number.isFinite(nowMs) || !Number.isFinite(windowMs) || windowMs <= 0) return windowMs;
  const rest = ((nowMs % windowMs) + windowMs) % windowMs;
  return rest === 0 ? windowMs : windowMs - rest;
}

/** Rotación del banner, con el corte en hora de Argentina. */
export function rotatePromoBanner<T>(items: readonly T[], nowMs: number): T[] {
  return rotateByTimeWindow(items, nowMs - ART_OFFSET_MS);
}

/**
 * Orden de los afiches según resultado: visitas por promo el 24 y 25/12/2026
 * (las seis activas a la vez) y pares vendidos en la web desde el 19/12.
 * Se actualiza a mano con los datos de cada semana. Un id que ya no está activo no molesta.
 */
export const PROMO_RESULT_ORDER: readonly string[] = [
  "3a4a995d-4d8a-4589-a55d-026a4c68b623", // 2x $24.000
  "4c7c5a22-3330-4eeb-a4f7-6c93796aa1ef", // $9.500
  "f1b7cb44-053d-4774-92fd-62441ca14467", // Perfectas para las fiestas
  "631b38dc-b1d5-4de5-bfb4-3d3f70ad1560", // $19.900
  "7186e355-cb1c-45c6-8666-389f22e1294b", // $21.000
  "9cad5d0f-7a9f-4c69-9945-e9ac29f90c95", // $18.000
];

/**
 * Primero la promo con mejor resultado, después las nuevas (todavía sin medir,
 * de más nueva a más vieja) y al final las demás, de mejor a peor.
 */
export function orderPromosByResult<P extends { campaignId: string; recencyMs: number }>(
  promos: readonly P[],
  resultOrder: readonly string[] = PROMO_RESULT_ORDER
): P[] {
  const rank = new Map(resultOrder.map((id, index) => [id, index]));
  const measured = promos
    .filter((promo) => rank.has(promo.campaignId))
    .sort((a, b) => rank.get(a.campaignId)! - rank.get(b.campaignId)!);
  const unmeasured = promos
    .filter((promo) => !rank.has(promo.campaignId))
    .sort((a, b) => b.recencyMs - a.recencyMs || a.campaignId.localeCompare(b.campaignId));
  return [...measured.slice(0, 1), ...unmeasured, ...measured.slice(1)];
}

/** Las promos quedan delante, en el orden recibido. Solo rotan las ofertas. */
export function stackPromosBeforeOffers<P, O>(
  promos: readonly P[],
  offers: readonly O[],
  nowMs: number
): Array<P | O> {
  return [...promos, ...rotatePromoBanner(offers, nowMs)];
}

export function msUntilNextPromoRotation(nowMs: number): number {
  return msUntilNextRotation(nowMs - ART_OFFSET_MS);
}
