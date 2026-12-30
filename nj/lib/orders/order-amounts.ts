/**
 * Regla única de montos de un pedido (espejo: admin/order-amounts.js y
 * client del dashboard). El total real lo calcula la base
 * (fn_order_canonical_total); acá solo se decide qué número mostrar.
 *
 * - Enviado, facturado o cobrado: se muestra lo registrado. Recalcularlo con las
 *   promos de hoy cambiaría montos que ya fueron correctos.
 * - Cerrado sin cobrar: manda el total real; si el guardado difiere, se avisa.
 * - Abierto: orders.total_amount (la base lo mantiene al cambiar los productos).
 *
 * payment_confirmed_at solo no prueba un cobro: la base lo completa al cerrar
 * retiro local, "otros" y cierres manuales.
 */

import { floorOrderTotalAr, formatPriceAr, parseOrderNotesObject } from "@/lib/orders/domain";

export type PriceLock = "enviado" | "facturado" | "cobrado";

export interface OrderAmountsInput {
  status: string | null;
  total_amount: number | null;
  notes?: string | null;
  correo_shipping_cost?: number | null;
  payment_confirmed_at?: string | null;
  invoice_status?: string | null;
}

export interface OrderAmountsEvidence {
  /** undefined: todavía no se pidió. null: no se pudo calcular. */
  realTotal?: number | null;
  /** Pago confirmado en el panel de Pagos (admin_order_payment_pending). */
  paymentConfirmed?: boolean;
  /** Lo registrado al cobrar/enviar (migración 437, si está aplicada). */
  chargedTotal?: number | null;
}

export interface OrderAmounts {
  products: number;
  /** Envío de Correo Argentino que se cobra junto con el pedido. */
  shipping: number;
  total: number;
  lock: PriceLock | null;
  /** Cerrado sin cobrar y todavía sin verificar contra el total real. */
  unverified: boolean;
  warning: string | null;
}

function normalizeStatus(status: string | null | undefined): string {
  return String(status || "").trim().toLowerCase();
}

export function getPriceLock(
  order: OrderAmountsInput,
  evidence: OrderAmountsEvidence = {}
): PriceLock | null {
  const status = normalizeStatus(order.status);
  if (status === "sent" || status === "devolución") return "enviado";
  if (order.invoice_status === "approved") return "facturado";
  if (evidence.chargedTotal != null || evidence.paymentConfirmed) return "cobrado";
  if (parseOrderNotesObject(order.notes).local_pickup_fulfilled_at) return "cobrado";
  return null;
}

/** Solo los cerrados sin cobro probado necesitan pedir el total real. */
export function needsRealTotal(
  order: OrderAmountsInput,
  evidence: OrderAmountsEvidence = {}
): boolean {
  return normalizeStatus(order.status) === "closed" && getPriceLock(order, evidence) === null;
}

export function resolveOrderAmounts(
  order: OrderAmountsInput,
  evidence: OrderAmountsEvidence = {}
): OrderAmounts {
  const stored = floorOrderTotalAr(order.total_amount);
  const shipping = Math.round(Number(order.correo_shipping_cost) || 0);
  const lock = getPriceLock(order, evidence);
  const amounts = (products: number, warning: string | null, unverified = false): OrderAmounts => ({
    products,
    shipping,
    total: products + shipping,
    lock,
    unverified,
    warning,
  });

  if (lock) {
    if (evidence.chargedTotal == null) return amounts(stored, null);
    const charged = floorOrderTotalAr(evidence.chargedTotal);
    return amounts(
      charged,
      charged === stored
        ? null
        : `El pedido se modificó después: ahora figura ${formatPriceAr(stored)}.`
    );
  }

  if (!needsRealTotal(order, evidence)) return amounts(stored, null);

  if (evidence.realTotal === undefined) return amounts(stored, null, true);
  if (evidence.realTotal === null) {
    return amounts(stored, "No pude verificar el total. No cobres sin revisarlo.", true);
  }

  const real = floorOrderTotalAr(evidence.realTotal);
  if (order.payment_confirmed_at) {
    // Puede estar cobrado en caja sin registro: no se pisa ninguno de los dos.
    return amounts(
      stored,
      real === stored
        ? null
        : `Figura pagado sin comprobante. Registrado ${formatPriceAr(stored)}, cálculo de hoy ${formatPriceAr(real)}.`
    );
  }
  return amounts(
    real,
    real === stored
      ? null
      : `El pedido tenía guardado ${formatPriceAr(stored)}. El total real es ${formatPriceAr(real)}.`
  );
}

/** "Productos $X · Envío $Y · Total a cobrar $Z" (sin envío: "Productos $X"). */
export function describeOrderAmounts(amounts: OrderAmounts): string {
  const products = `Productos ${formatPriceAr(amounts.products)}`;
  if (!amounts.shipping) return products;
  return `${products} · Envío Correo ${formatPriceAr(amounts.shipping)} · Total a cobrar ${formatPriceAr(amounts.total)}`;
}
