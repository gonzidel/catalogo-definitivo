/**
 * El texto de un aviso de cierre (admin_order_message_notifications.message) es
 * una foto del momento del cierre. Antes de copiarlo o enviarlo se reescribe con
 * el total real vigente. Si no se puede calcular, no se usa ningún monto viejo:
 * ni el del texto ni el de la tarjeta (orders.total_amount puede estar mal).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { floorOrderTotalAr, formatPriceAr, parseOrderNotesObject } from "@/lib/orders/domain";
import { getPriceLock, type PriceLock } from "@/lib/orders/order-amounts";
import { loadOrderAmountsEvidence } from "@/lib/orders/order-amounts-loader";
import { loadOrderCloseLock } from "@/lib/orders/order-promo-pricing";

const CORREO_KIND = "customer_closed_correo";
const TIMEOUT_MS = 12_000;

const MONEY = String.raw`\$(\d+(?:[.,]\d{3})*)`;
const PRODUCTS_RE = new RegExp(`(Productos: \\*)${MONEY}(?=\\*)`);
const SHIPPING_RE = new RegExp(`(Envío: \\*)${MONEY}(?=\\*)`);
const TRANSFER_RE = new RegExp(`(Total a transferir: )${MONEY}(?=\\*)`);
const ORDER_TOTAL_RE = new RegExp(`(El total de tu pedido es de \\*)${MONEY}(?=\\*)`);

export interface ClosedNoticeAmounts {
  products: number;
  /** Solo Correo Argentino: el resto paga el envío aparte, al transportista. */
  shipping: number | null;
  total: number;
}

export interface ClosedNoticeOrderData {
  status: string | null;
  cardTotal: number | null;
  notes: string | null;
  correoShippingCost: number | null;
  /** rpc_closed_order_products_total (fn_order_canonical_total). */
  canonicalTotal: number | null;
  /** Ya enviado, facturado o cobrado: vale lo registrado, no el cálculo de hoy. */
  lock?: PriceLock | null;
  /** Figura pagado sin comprobante de cobro (ver order-amounts.ts). */
  paidWithoutProof?: boolean;
}

export type ClosedNoticeEvaluation =
  | { ok: false; reason: string }
  | {
      ok: true;
      text: string;
      previous: ClosedNoticeAmounts;
      current: ClosedNoticeAmounts;
      changed: boolean;
      /** El precio de los productos quedó por encima del texto o de la tarjeta. */
      productsWentUp: boolean;
      warnings: string[];
    };

export interface ClosedNotice {
  orderId: string | null;
  kind: string;
  message: string;
  createdAt: string;
}

function readAmount(message: string, re: RegExp): number | null {
  const match = message.match(re);
  return match ? Number(match[2].replace(/[.,]/g, "")) : null;
}

export function parseClosedNoticeAmounts(
  message: string,
  kind: string
): ClosedNoticeAmounts | null {
  if (kind === CORREO_KIND) {
    const products = readAmount(message, PRODUCTS_RE);
    const shipping = readAmount(message, SHIPPING_RE);
    const total = readAmount(message, TRANSFER_RE);
    if (products == null || shipping == null || total == null) return null;
    return { products, shipping, total };
  }
  const total = readAmount(message, ORDER_TOTAL_RE);
  return total == null ? null : { products: total, shipping: null, total };
}

export function rewriteClosedNoticeAmounts(message: string, amounts: ClosedNoticeAmounts): string {
  // Los avisos guardados por SQL usan coma de miles; los armados en TS, punto.
  const separator = /\$\d+,\d{3}/.test(message) ? "," : ".";
  const put = (text: string, re: RegExp, amount: number) =>
    text.replace(
      re,
      (_match, label: string) =>
        `${label}$${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, separator)}`
    );

  if (amounts.shipping == null) return put(message, ORDER_TOTAL_RE, amounts.total);
  let next = put(message, PRODUCTS_RE, amounts.products);
  next = put(next, SHIPPING_RE, amounts.shipping);
  return put(next, TRANSFER_RE, amounts.total);
}

function notesShipping(notes: string | null): number {
  const parsed = parseOrderNotesObject(notes);
  return Math.max(0, Number(parsed.shipping ?? parsed.shipping_cost ?? 0) || 0);
}

export function evaluateClosedNotice(
  notice: Pick<ClosedNotice, "message" | "kind">,
  order: ClosedNoticeOrderData
): ClosedNoticeEvaluation {
  const status = String(order.status || "");
  if (status !== "closed" && status !== "sent") {
    return { ok: false, reason: "El pedido ya no está cerrado (se reabrió o se canceló)." };
  }

  const canonical = order.lock ? order.cardTotal : order.canonicalTotal;
  if (canonical == null || !Number.isFinite(canonical)) {
    return { ok: false, reason: "No pude calcular el total real del pedido." };
  }
  if (canonical <= 0) {
    return { ok: false, reason: "El total real da $0. Revisá los productos del pedido." };
  }

  const previous = parseClosedNoticeAmounts(notice.message, notice.kind);
  if (!previous) {
    return { ok: false, reason: "No reconozco el monto dentro del texto guardado." };
  }

  let shipping: number | null = null;
  if (notice.kind === CORREO_KIND) {
    shipping = Math.round(Number(order.correoShippingCost) || 0);
    if (shipping <= 0) {
      return { ok: false, reason: "Falta el costo de envío de Correo Argentino." };
    }
  }

  const products = floorOrderTotalAr(canonical);
  const current: ClosedNoticeAmounts = { products, shipping, total: products + (shipping ?? 0) };
  const cardTotal = floorOrderTotalAr(order.cardTotal);
  const warnings: string[] = [];

  if (order.lock) {
    warnings.push(`El pedido ya figura ${order.lock}: se usa el monto registrado, sin recalcular.`);
  } else if (order.paidWithoutProof) {
    warnings.push("El pedido figura pagado sin comprobante. Revisá si ya se cobró antes de avisar.");
  }
  if (cardTotal !== products) {
    warnings.push(
      `La tarjeta muestra ${formatPriceAr(cardTotal)} y el total real de productos es ${formatPriceAr(products)}. Se usa el real.`
    );
  }
  const extraShipping = shipping == null ? 0 : notesShipping(order.notes);
  if (extraShipping > 0) {
    warnings.push(
      `El pedido además tiene un envío de ${formatPriceAr(extraShipping)} sumado a los productos. Puede estar cobrado dos veces.`
    );
  }

  return {
    ok: true,
    text: rewriteClosedNoticeAmounts(notice.message, current),
    previous,
    current,
    changed:
      previous.products !== current.products ||
      previous.shipping !== current.shipping ||
      previous.total !== current.total,
    productsWentUp: products > previous.products || (cardTotal > 0 && products > cardTotal),
    warnings,
  };
}

/**
 * Sin SQL 438, fn_order_promo_discount solo mira promos activas hoy: si una se desactivó o se
 * editó después del cierre, el total real sube solo. Una promo borrada no deja
 * rastro y no se puede detectar acá.
 */
async function promosChangedSince(
  supabase: SupabaseClient,
  orderId: string,
  since: string
): Promise<boolean> {
  const promos = await supabase
    .from("promotions")
    .select("id")
    .in("promo_type", ["2x1", "2xMonto"])
    .gt("updated_at", since);
  if (promos.error) throw promos.error;
  if (!promos.data?.length) return false;

  const items = await supabase
    .from("order_items")
    .select("variant_id, status")
    .eq("order_id", orderId);
  if (items.error) throw items.error;
  const variantIds = (items.data ?? [])
    .filter((item) => !["cancelled", "expired", "missing"].includes(String(item.status)))
    .map((item) => item.variant_id as string | null)
    .filter((id): id is string => Boolean(id));
  if (!variantIds.length) return false;

  const [variants, promoItems] = await Promise.all([
    supabase.from("product_variants").select("id, product_id").in("id", variantIds),
    supabase
      .from("promotion_items")
      .select("product_id, variant_id")
      .in(
        "promotion_id",
        promos.data.map((promo) => promo.id as string)
      ),
  ]);
  if (variants.error) throw variants.error;
  if (promoItems.error) throw promoItems.error;

  const inOrder = new Set(variantIds);
  const productsInOrder = new Set((variants.data ?? []).map((v) => v.product_id as string));
  return (promoItems.data ?? []).some((row) =>
    row.variant_id ? inOrder.has(row.variant_id) : productsInOrder.has(row.product_id)
  );
}

async function loadAndEvaluate(
  supabase: SupabaseClient,
  notice: ClosedNotice,
  orderId: string
): Promise<ClosedNoticeEvaluation> {
  const order = await supabase
    .from("orders")
    .select(
      "id, status, total_amount, notes, correo_shipping_cost, closed_at, payment_confirmed_at, invoice_status"
    )
    .eq("id", orderId)
    .maybeSingle();
  if (order.error) throw order.error;
  if (!order.data) return { ok: false, reason: "No encontré el pedido." };

  const evidence = (await loadOrderAmountsEvidence(supabase, [order.data])).get(orderId) ?? {};
  const lock = getPriceLock(order.data, evidence);
  const evaluation = evaluateClosedNotice(notice, {
    status: order.data.status,
    cardTotal: order.data.total_amount == null ? null : Number(order.data.total_amount),
    notes: order.data.notes,
    correoShippingCost: order.data.correo_shipping_cost,
    canonicalTotal: evidence.realTotal ?? null,
    lock,
    paidWithoutProof: !lock && Boolean(order.data.payment_confirmed_at),
  });
  if (!evaluation.ok || lock || !evaluation.productsWentUp) return evaluation;

  try {
    // Con el precio fijado al cierre (SQL 438) una promo no puede haber subido el total.
    if (await loadOrderCloseLock(supabase, orderId)) return evaluation;
    const since = order.data.closed_at || notice.createdAt;
    if (await promosChangedSince(supabase, orderId, since)) {
      evaluation.warnings.push(
        "Una promo de estos productos se cambió o desactivó después del cierre: el aumento puede venir de ahí. Definí qué precio respetar antes de avisar."
      );
    }
  } catch {
    evaluation.warnings.push("No pude revisar si cambió alguna promo después del cierre.");
  }
  return evaluation;
}

export async function loadClosedNotice(
  supabase: SupabaseClient,
  notice: ClosedNotice,
  timeoutMs = TIMEOUT_MS
): Promise<ClosedNoticeEvaluation> {
  if (!notice.orderId) return { ok: false, reason: "El aviso no tiene un pedido asociado." };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  try {
    return await Promise.race([loadAndEvaluate(supabase, notice, notice.orderId), timeout]);
  } catch {
    return { ok: false, reason: "No pude calcular el total real. Revisá la conexión." };
  } finally {
    clearTimeout(timer);
  }
}

export function formatClosedNoticeAmounts(amounts: ClosedNoticeAmounts): string {
  if (amounts.shipping == null) return formatPriceAr(amounts.total);
  return `${formatPriceAr(amounts.products)} + envío ${formatPriceAr(amounts.shipping)} = ${formatPriceAr(amounts.total)}`;
}
