/**
 * Regla única de montos de un pedido. Espejo de nj/lib/orders/order-amounts.ts
 * (nj/lib/orders/order-amounts-parity.test.ts comprueba que den lo mismo).
 *
 * - Enviado, facturado o cobrado: se muestra lo registrado.
 * - Cerrado sin cobrar: manda el total real (rpc_closed_order_products_total);
 *   si el guardado difiere, se avisa.
 * - Abierto: orders.total_amount.
 *
 * payment_confirmed_at solo no prueba un cobro: la base lo completa al cerrar
 * retiro local, "otros" y cierres manuales.
 */

const RPC_CONCURRENCY = 4;
const CHUNK = 100;

function floorTen(value) {
  const amount = Number(value) || 0;
  return amount <= 0 ? 0 : Math.floor(amount / 10) * 10;
}

function formatPrice(value) {
  return `$${Math.round(Number(value) || 0).toLocaleString("es-AR")}`;
}

function parseNotes(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeStatus(status) {
  return String(status || "").trim().toLowerCase();
}

export function getPriceLock(order, evidence = {}) {
  const status = normalizeStatus(order.status);
  if (status === "sent" || status === "devolución") return "enviado";
  if (order.invoice_status === "approved") return "facturado";
  if (evidence.paymentConfirmed) return "cobrado";
  if (parseNotes(order.notes).local_pickup_fulfilled_at) return "cobrado";
  return null;
}

export function needsRealTotal(order, evidence = {}) {
  return normalizeStatus(order.status) === "closed" && getPriceLock(order, evidence) === null;
}

export function resolveOrderAmounts(order, evidence = {}) {
  const stored = floorTen(order.total_amount);
  const shipping = Math.round(Number(order.correo_shipping_cost) || 0);
  const lock = getPriceLock(order, evidence);
  const delivered = Boolean(parseNotes(order.notes).local_pickup_fulfilled_at);
  const amounts = (products, warning, unverified = false) => ({
    delivered,
    products,
    shipping,
    total: products + shipping,
    lock,
    unverified,
    warning,
  });

  if (!needsRealTotal(order, evidence)) return amounts(stored, null);

  if (evidence.realTotal === undefined) return amounts(stored, null, true);
  if (evidence.realTotal === null) {
    return amounts(stored, "No pude verificar el total. No cobres sin revisarlo.", true);
  }

  const real = floorTen(evidence.realTotal);
  if (order.payment_confirmed_at) {
    return amounts(
      stored,
      real === stored
        ? null
        : `Figura pagado sin comprobante. Registrado ${formatPrice(stored)}, cálculo de hoy ${formatPrice(real)}.`
    );
  }
  return amounts(
    real,
    real === stored
      ? null
      : `El pedido tenía guardado ${formatPrice(stored)}. El total real es ${formatPrice(real)}.`
  );
}

async function loadPaymentConfirmed(supabase, ids) {
  const confirmed = new Set();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("admin_order_payment_pending")
      .select("order_id")
      .in("order_id", ids.slice(i, i + CHUNK))
      .not("confirmed_at", "is", null);
    if (error) return confirmed;
    for (const row of data || []) confirmed.add(String(row.order_id));
  }
  return confirmed;
}

async function loadRealTotal(supabase, orderId) {
  try {
    const { data, error } = await supabase.rpc("rpc_closed_order_products_total", {
      p_order_id: orderId,
    });
    if (error || data == null || data === "") return null;
    const total = Number(data);
    return Number.isFinite(total) ? total : null;
  } catch {
    return null;
  }
}

export async function loadOrderAmountsEvidence(supabase, orders) {
  const confirmed = await loadPaymentConfirmed(supabase, orders.map((o) => o.id));
  const out = new Map(orders.map((o) => [o.id, { paymentConfirmed: confirmed.has(o.id) }]));
  const pending = orders.filter((o) => needsRealTotal(o, out.get(o.id)));
  let next = 0;
  const worker = async () => {
    while (next < pending.length) {
      const order = pending[next++];
      out.get(order.id).realTotal = await loadRealTotal(supabase, order.id);
    }
  };
  await Promise.all(Array.from({ length: RPC_CONCURRENCY }, worker));
  return out;
}

/** Reglas de promo fijadas al cerrar (SQL 438). Vacío si todavía no está aplicada. */
export async function loadCloseLocks(supabase, orderIds) {
  const locks = new Map();
  for (let i = 0; i < orderIds.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("order_price_locks")
      .select("order_id, locked_at, promo_rules")
      .in("order_id", orderIds.slice(i, i + CHUNK))
      .is("released_at", null);
    if (error) return locks;
    for (const row of data || []) locks.set(String(row.order_id), row);
  }
  return locks;
}

export function closeLockDate(lock) {
  return new Date(lock.locked_at).toLocaleDateString("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
  });
}

/** Las reglas guardadas, con la forma que usa computeOrderItemsPromoDiscount. */
export function closeLockPromotions(lock, productIdByVariant) {
  const variantIds = [...productIdByVariant.keys()];
  return (lock.promo_rules || []).map((rule) => ({
    promotion_id: rule.id,
    promo_type: rule.promo_type,
    fixed_amount: rule.fixed_amount,
    start_date: rule.start_date,
    end_date: rule.end_date,
    variant_ids: variantIds.filter((variantId) =>
      (rule.items || []).some((item) =>
        item.variant_id
          ? item.variant_id === variantId
          : item.product_id === productIdByVariant.get(variantId)
      )
    ),
  }));
}

// Último total informado a la clienta. Espejo de nj/lib/orders/informed-total.ts.
export const CLOSED_NOTICE_KINDS = [
  "customer_closed_cod",
  "customer_closed_transfer",
  "customer_closed_correo",
];

const MONEY = String.raw`\$(\d+(?:[.,]\d{3})*)`;
const PRODUCTS_RE = new RegExp(`(Productos: \\*)${MONEY}(?=\\*)`);
const SHIPPING_RE = new RegExp(`(Envío: \\*)${MONEY}(?=\\*)`);
const TRANSFER_RE = new RegExp(`(Total a transferir: )${MONEY}(?=\\*)`);
const ORDER_TOTAL_RE = new RegExp(`(El total de tu pedido es de \\*)${MONEY}(?=\\*)`);

function readAmount(message, re) {
  const match = String(message || "").match(re);
  return match ? Number(match[2].replace(/[.,]/g, "")) : null;
}

export function parseClosedNoticeAmounts(message, kind) {
  if (kind === "customer_closed_correo") {
    const products = readAmount(message, PRODUCTS_RE);
    const shipping = readAmount(message, SHIPPING_RE);
    const total = readAmount(message, TRANSFER_RE);
    if (products == null || shipping == null || total == null) return null;
    return { products, shipping, total };
  }
  const total = readAmount(message, ORDER_TOTAL_RE);
  return total == null ? null : { products: total, shipping: null, total };
}

export function rewriteClosedNoticeAmounts(message, amounts) {
  const separator = /\$\d+,\d{3}/.test(message) ? "," : ".";
  const put = (text, re, amount) =>
    text.replace(
      re,
      (_match, label) => `${label}$${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, separator)}`
    );
  if (amounts.shipping == null) return put(message, ORDER_TOTAL_RE, amounts.total);
  let next = put(message, PRODUCTS_RE, amounts.products);
  next = put(next, SHIPPING_RE, amounts.shipping);
  return put(next, TRANSFER_RE, amounts.total);
}

// Las filas agregadas al copiar traen copied_at del reloj de la PC; created_at es del servidor.
const informedTime = (row) => Math.max(Date.parse(row.copied_at), Date.parse(row.created_at) || 0);

const newest = (rows, time) => [...rows].sort((a, b) => time(b) - time(a))[0] || null;

/**
 * Compara el total vigente con el del último aviso copiado. `differs`: hay que
 * volver a avisar. Null si no hay un aviso copiado o ya se entregó en el local.
 */
export function evaluateInformedTotal(rows, amounts) {
  if (!amounts || amounts.unverified || amounts.delivered) return null;
  const notices = (rows || []).filter((row) => CLOSED_NOTICE_KINDS.includes(row.kind));
  const informedRow = newest(
    notices.filter((row) => row.copied_at && parseClosedNoticeAmounts(row.message, row.kind)),
    informedTime
  );
  if (!informedRow) return null;
  const pending = newest(
    notices.filter((row) => !row.copied_at && !row.dismissed_at),
    (row) => Date.parse(row.created_at)
  );
  const template = pending || informedRow;

  const totalFor = (kind) => (kind === "customer_closed_correo" ? amounts.total : amounts.products);
  const current = totalFor(informedRow.kind);
  const informed = floorTen(
    parseClosedNoticeAmounts(informedRow.message, informedRow.kind).total
  );

  const isCorreo = template.kind === "customer_closed_correo";
  const updatedText =
    parseClosedNoticeAmounts(template.message, template.kind) && (!isCorreo || amounts.shipping > 0)
      ? rewriteClosedNoticeAmounts(template.message, {
          products: amounts.products,
          shipping: isCorreo ? amounts.shipping : null,
          total: totalFor(template.kind),
        })
      : null;

  return {
    informed,
    informedAt: informedRow.copied_at,
    current,
    differs: informed !== current,
    template,
    updatedText,
  };
}
