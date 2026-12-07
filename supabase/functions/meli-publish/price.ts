/**
 * Cálculo del precio de Mercado Libre. Módulo PURO: recibe una función `quote` que, para un precio,
 * devuelve lo que cobra ML (cargo por vender, incluye cuotas y costo fijo) y el costo del envío gratis
 * para el vendedor. En producción `quote` llama a /sites/MLA/listing_prices y
 * /users/{id}/shipping_options/free; en las pruebas es una simulación.
 *
 * Objetivo (NEGOCIO CONFIRMADO): que lo que se recibe, `neto = precio - cargo - envío`, sea el precio
 * mayorista de FyL (`target`), con un precio redondo y una tolerancia de hasta +2 % sobre el objetivo.
 * Nunca se elige un precio cuyo neto quede POR DEBAJO del objetivo.
 *
 * El neto no es continuo: el costo fijo desaparece y el descuento de envío sube por tramos de precio, así
 * que puede saltar. Por eso se verifica cada candidato con una consulta real y, si ningún precio redondo
 * cae en la ventana, se devuelve el mejor con `withinWindow = false` para que una persona decida.
 *
 * No incluye impuestos (retenciones): pendiente confirmar en "Información fiscal" de la cuenta.
 */

export type Quote = {
  /** sale_fee_amount de listing_prices: comisión + cuotas + costo fijo. */
  saleFee: number;
  /** list_cost de shipping_options/free: lo que paga el vendedor por el envío gratis. */
  shippingCost: number;
};

export type SolveOptions = {
  /** Precio mayorista de FyL por par: lo que queremos recibir. */
  target: number;
  quote: (price: number) => Promise<Quote>;
  /** Tolerancia hacia arriba, en %. Por defecto 2. */
  maxOverPct?: number;
  /** Pasos de redondeo, del más "redondo" al más fino. Por defecto 1000, 500, 100, 10. */
  steps?: number[];
  /** Estimación inicial de la fracción que se lleva ML (0.30 = 30 %). */
  initialFeeRate?: number;
  /** Precio mínimo permitido por ML en la categoría. */
  minPrice?: number;
  /** Tope de consultas, para no agotar el límite de la API. */
  maxQuotes?: number;
};

export type Solution = {
  price: number;
  net: number;
  /** (neto - objetivo) / objetivo, en %. */
  overPct: number;
  step: number;
  withinWindow: boolean;
  quotes: number;
  breakdown: { saleFee: number; shippingCost: number };
};

export async function solvePrice(opts: SolveOptions): Promise<Solution> {
  const target = opts.target;
  if (!(target > 0)) throw new Error("target_invalido");
  const maxOver = (opts.maxOverPct ?? 2) / 100;
  const steps = opts.steps ?? [1000, 500, 100, 10];
  const minPrice = opts.minPrice ?? 1000;
  const maxQuotes = opts.maxQuotes ?? 40;
  const fine = steps[steps.length - 1];

  const cache = new Map<number, Quote & { net: number }>();
  let calls = 0;
  async function net(price: number) {
    const hit = cache.get(price);
    if (hit) return hit;
    if (calls >= maxQuotes) throw new Error("limite_de_consultas");
    calls++;
    const q = await opts.quote(price);
    const full = { ...q, net: price - q.saleFee - q.shippingCost };
    cache.set(price, full);
    return full;
  }

  // 1) Acotar: hallar un precio donde el neto ya alcance el objetivo.
  const guess = Math.max(minPrice, Math.ceil(target / (1 - (opts.initialFeeRate ?? 0.3)) / fine) * fine);
  let lo = Math.max(minPrice, fine);
  let hi = guess;
  let probe = await net(hi);
  while (probe.net < target) {
    lo = hi;
    hi = Math.ceil((hi * 1.5) / fine) * fine;
    probe = await net(hi);
    if (hi > 5_000_000) throw new Error("sin_solucion");
  }

  // 2) Bisección sobre múltiplos del paso más fino: menor precio con neto >= objetivo.
  let a = Math.floor(lo / fine);
  let b = hi / fine; // neto(b*fine) >= objetivo
  while (a < b) {
    const mid = Math.floor((a + b) / 2);
    const price = Math.max(mid * fine, minPrice);
    if ((await net(price)).net >= target) b = mid;
    else a = mid + 1;
  }
  const exact = Math.max(b * fine, minPrice);

  // 3) Del paso más redondo al más fino: el primer candidato dentro de la ventana.
  let best: { price: number; q: Quote & { net: number }; step: number } | null = null;
  for (const step of steps) {
    const candidate = Math.max(Math.ceil(exact / step) * step, minPrice);
    const q = await net(candidate);
    if (q.net >= target && q.net <= target * (1 + maxOver)) {
      best = { price: candidate, q, step };
      break;
    }
  }
  let withinWindow = true;
  if (!best) {
    // Ningún precio redondo cae en la ventana: se devuelve el menor precio válido.
    withinWindow = false;
    best = { price: exact, q: await net(exact), step: fine };
  }

  return {
    price: best.price,
    net: best.q.net,
    overPct: ((best.q.net - target) / target) * 100,
    step: best.step,
    withinWindow,
    quotes: calls,
    breakdown: { saleFee: best.q.saleFee, shippingCost: best.q.shippingCost },
  };
}
