// admin/orders-domain.js
// Capa compartida de dominio para pedidos (sin dependencias de UI/DOM).
// Extraída desde orders.js y order-creator.js — misma semántica, sin reglas nuevas.

import { normalizeSize } from "../scripts/utils/size-normalizer.js?v=m260607";

export function normalizeCustomerSearchText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeCustomerSearch(value) {
  return normalizeCustomerSearchText(value)
    .split(" ")
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Dígitos locales AR sin prefijo país ni 0 inicial (para comparar sufijos). */
export function normalizePhoneDigitsForMatch(text) {
  let d = String(text || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("54") && d.length > 10) d = d.slice(2);
  if (d.startsWith("0")) d = d.slice(1);
  return d;
}

export const PHONE_SEARCH_SUFFIX_LEN = 7;

export function getPhoneSearchSuffix(text, suffixLen = PHONE_SEARCH_SUFFIX_LEN) {
  const d = normalizePhoneDigitsForMatch(text);
  if (!d) return "";
  const len = Math.min(suffixLen, d.length);
  return len >= 4 ? d.slice(-len) : "";
}

/** Coincide por últimos N dígitos (prioridad 7): tolera +54, espacios, guiones, etc. */
export function phonesMatchBySuffix(
  queryText,
  storedPhone,
  suffixLen = PHONE_SEARCH_SUFFIX_LEN
) {
  const q = normalizePhoneDigitsForMatch(queryText);
  const p = normalizePhoneDigitsForMatch(storedPhone);
  if (!q || !p) return false;

  const compareLen = Math.min(suffixLen, q.length, p.length);
  if (compareLen < 4) return false;

  if (q.length >= suffixLen && p.length >= suffixLen) {
    return q.slice(-suffixLen) === p.slice(-suffixLen);
  }

  return q.slice(-compareLen) === p.slice(-compareLen);
}

export function customerMatchesFlexible(searchTerm, customer) {
  const normQuery = normalizeCustomerSearchText(searchTerm);
  const tokens = tokenizeCustomerSearch(normQuery);
  const fullName = normalizeCustomerSearchText(customer?.full_name || "");
  const dni = String(customer?.dni || "").toLowerCase();
  const email = String(customer?.email || "").toLowerCase();
  const customerNumber = String(customer?.customer_number || "").toLowerCase();
  const queryDigits = normalizePhoneDigitsForMatch(searchTerm);

  if (fullName === normQuery) return true;
  if (fullName.startsWith(normQuery)) return true;
  if (tokens.length > 0 && tokens.every((t) => fullName.includes(t))) return true;
  if (customerNumber && customerNumber.includes(normQuery)) return true;
  if (dni && dni.includes(normQuery)) return true;
  if (email && email.includes(normQuery)) return true;
  if (queryDigits && phonesMatchBySuffix(searchTerm, customer?.phone)) return true;
  if (queryDigits && String(customer?.phone || "").replace(/\D/g, "").includes(queryDigits)) {
    return true;
  }
  return false;
}

export function rankCustomersForSearch(customers, normQuery, tokens) {
  return [...customers]
    .map((customer) => {
      const fullName = normalizeCustomerSearchText(customer.full_name || "");
      const dni = String(customer.dni || "").toLowerCase();
      const email = String(customer.email || "").toLowerCase();
      const phone = normalizePhoneDigitsForMatch(customer.phone || "");
      const customerNumber = String(customer.customer_number || "").toLowerCase();
      const queryDigits = normalizePhoneDigitsForMatch(normQuery);
      const allTokensMatch = tokens.length > 0 && tokens.every((t) => fullName.includes(t));
      const startsWithAllTokens =
        tokens.length > 0 &&
        fullName &&
        tokens.every((t) => fullName.startsWith(t) || fullName.includes(` ${t}`));

      let score = 0;
      if (fullName === normQuery) score += 140;
      if (fullName.startsWith(normQuery)) score += 100;
      if (startsWithAllTokens) score += 75;
      if (allTokensMatch) score += 55;
      if (customerNumber && customerNumber.includes(normQuery)) score += 45;
      if (dni && dni.includes(normQuery)) score += 35;
      if (queryDigits && phonesMatchBySuffix(normQuery, customer.phone)) score += 90;
      else if (queryDigits && phone.includes(queryDigits)) score += 35;
      if (email && email.includes(normQuery)) score += 20;
      if (!fullName && (dni || email || customerNumber || phone)) score += 5;

      return { customer, score, fullName };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.fullName.localeCompare(b.fullName, "es", { sensitivity: "base" });
    })
    .map((row) => row.customer);
}

export function isManualMissingOrderItem(item) {
  const status = String(item?.status || "").trim().toLowerCase();
  return status === "missing" && Boolean(item?.admin_confirmed_missing);
}

// Ítems nuevos (post-fix 179): picked pero con trazabilidad de confirmación manual.
export function isPickedManualConfirmed(item) {
  const status = String(item?.status || "").trim().toLowerCase();
  return status === "picked" && Boolean(item?.admin_confirmed_missing);
}

export function parseOrderNotesObject(rawNotes) {
  if (!rawNotes) return {};
  if (typeof rawNotes === "object" && !Array.isArray(rawNotes)) return rawNotes;
  try {
    const parsed = JSON.parse(String(rawNotes));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // ignore parse errors, fallback to empty object
  }
  return {};
}

const LEGACY_PEDIDOS_RETIRO_ORIGINS = new Set(["public_sales", "retiro", "admin_local"]);

/**
 * Pedido que en NJ vive en el Kanban Retiro (`/nj/admin/retiro`), no en Pedidos.
 * Misma regla que `isLocalPickupBoardOrder`: solo señal explícita.
 * El transporte "Retira local" del perfil NO oculta el pedido de cerrados
 * (rótulos). `kanban_scope = shipping` gana. `local_pickup_fulfilled_at`
 * = ya cobrado en local: no es cerrado de envío.
 *
 * `transportLabel` se acepta por compatibilidad de callers; ya no clasifica.
 */
export function isRetiroBoardOrderForLegacyPedidos(order, transportLabel = "") {
  void transportLabel;
  if (!order) return false;
  const notes = parseOrderNotesObject(order.notes);
  const scope = String(notes.kanban_scope || "").trim().toLowerCase();
  if (scope === "shipping") return false;
  if (scope === "local_pickup") return true;
  if (notes.mirrored_from_local_order === true) return true;
  const origin = String(notes.retiro_origin || "").trim().toLowerCase();
  if (LEGACY_PEDIDOS_RETIRO_ORIGINS.has(origin)) return true;
  if (order.local_deferred_pickup === true) return true;
  if (notes.local_pickup_fulfilled_at) return true;
  return false;
}

/**
 * Paridad con `orders_one_open_per_customer_idx`: un retiro ya cobrado queda
 * `closed` para siempre (nunca pasa a `sent`) y no bloquea un pedido nuevo.
 */
export function countsAsOpenOrderForCustomer(order) {
  if (!order) return false;
  if (String(order.status || "").trim().toLowerCase() !== "closed") return true;
  return !parseOrderNotesObject(order.notes).local_pickup_fulfilled_at;
}

/** Quitar un producto deja la fila en order_items con status cancelled; no se borra. */
export function isCancelledOrderItem(item) {
  return String(item?.status || "").trim().toLowerCase() === "cancelled";
}

/** Ítem marcado sin stock (no se factura ni se imprime en ticket/rótulo). */
export function isMissingOrderItem(item) {
  return String(item?.status || "").trim().toLowerCase() === "missing";
}

/**
 * Ítems vigentes para imprimir, contar y cobrar.
 * Excluye cancelled (quitados) y missing (sin stock) — paridad con
 * orders.total_amount post-354/356. Acepta un pedido o un array.
 */
export function getActiveOrderItems(orderOrItems) {
  const items = Array.isArray(orderOrItems)
    ? orderOrItems
    : (Array.isArray(orderOrItems?.order_items) ? orderOrItems.order_items : []);
  return items.filter(
    (item) => !isCancelledOrderItem(item) && !isMissingOrderItem(item)
  );
}

export function sumOrderItemQuantities(items) {
  return (items || []).reduce((sum, item) => sum + (Number(item?.quantity) || 0), 0);
}

/** Corte de red / timeout: no es un choque de stock (disponible < solicitado). */
export function isTransientNetworkError(err) {
  const name = String(err?.name ?? "");
  const message = String(err?.message ?? err ?? "");
  if (name === "AbortError") return true;
  if (/failed to fetch|networkerror|network request failed|load failed|fyl_timeout|err_network|err_internet|failed to load/i.test(message)) {
    return true;
  }
  return name === "TypeError" && /fetch|network|failed|load/i.test(message);
}

export function isNetworkStockPendingReason(rawReason) {
  return isTransientNetworkError(String(rawReason || "").trim());
}

export function parseStockPendingReasonConflict(rawReason) {
  const reason = String(rawReason || "");
  if (!reason) return null;
  const variantMatch = reason.match(/variant=([0-9a-fA-F-]{36})/);
  const sizeMatch = reason.match(/size=([^,\s)]+)/i);
  const availableMatch = reason.match(/disponible=(\d+)/i);
  const requestedMatch = reason.match(/solicitado=(\d+)/i);
  if (!variantMatch) return null;
  return {
    variant_id: variantMatch[1],
    size: normalizeSize(sizeMatch?.[1] || ""),
    available: Number(availableMatch?.[1] || 0),
    requested: Number(requestedMatch?.[1] || 0),
  };
}

export function describeStockPendingConflict(order, parsedConflict, fallbackReason = "") {
  if (!parsedConflict?.variant_id) return fallbackReason || "Conflicto de stock sin detalle.";
  const items = Array.isArray(order?.order_items) ? order.order_items : [];
  const targetItem = items.find((item) => {
    const sameVariant = String(item?.variant_id || "") === String(parsedConflict.variant_id);
    const sameSize = normalizeSize(item?.size || "") === parsedConflict.size;
    return sameVariant && sameSize;
  });
  if (!targetItem) return fallbackReason || "Conflicto de stock sin detalle.";
  const productLabel = [targetItem.product_name || "Producto", targetItem.color || "-", targetItem.size || "-"].join(" · ");
  return `${productLabel} | Disponible: ${parsedConflict.available} · Solicitado: ${parsedConflict.requested}`;
}

export function clampIncidentPoints(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(3, Math.floor(n));
}

/**
 * Calcula el descuento total de promociones 2x1/2xMonto para un conjunto de items de pedido.
 * Función pura (sin I/O): recibe las promociones activas ya resueltas
 * (rpc get_active_promotions_for_variants) y una función para resolver el precio unitario
 * de cada item (ya con oferta por color aplicada, ej. price_snapshot).
 *
 * Misma fórmula que orders.js / closed-orders.js / orders-ops.js (fix 2026-07-21/23: las
 * unidades que no completan pareja en 2xMonto pagan precio normal, no se descuentan como si
 * formaran un par completo).
 *
 * @param {Array<{variant_id: string, quantity: number}>} items
 * @param {Array<{promotion_id: string, variant_ids: string[], promo_type: string, fixed_amount?: number}>} promotions
 * @param {(item: object) => number} getUnitPrice
 * @returns {number} descuento total (positivo) a restar del subtotal bruto
 */
export function computeOrderItemsPromoDiscount(items, promotions, getUnitPrice) {
  if (!Array.isArray(items) || items.length === 0 || !Array.isArray(promotions) || promotions.length === 0) {
    return 0;
  }

  const itemVariantMap = new Map();
  for (const item of items) {
    const variantId = item?.variant_id;
    if (!variantId) continue;
    if (!itemVariantMap.has(variantId)) itemVariantMap.set(variantId, []);
    itemVariantMap.get(variantId).push(item);
  }
  if (itemVariantMap.size === 0) return 0;

  let totalDiscount = 0;

  for (const promo of promotions) {
    const variantIdsInPromo = promo?.variant_ids || [];
    const itemsInPromo = [];
    for (const variantId of variantIdsInPromo) {
      const variantItems = itemVariantMap.get(variantId) || [];
      itemsInPromo.push(...variantItems);
    }
    if (itemsInPromo.length === 0) continue;

    let totalQuantity = 0;
    let totalPrice = 0;
    for (const item of itemsInPromo) {
      const qty = Number(item?.quantity) || 0;
      const price = Number(getUnitPrice(item)) || 0;
      totalQuantity += qty;
      totalPrice += qty * price;
    }
    if (totalQuantity < 2) continue;

    const groups = Math.floor(totalQuantity / 2);
    const averagePrice = totalPrice / totalQuantity;
    let discount = 0;

    if (promo.promo_type === "2x1") {
      discount = groups * averagePrice;
    } else if (promo.promo_type === "2xMonto" && promo.fixed_amount) {
      // Unidades que no completan un par de 2 pagan precio normal (no se descuentan).
      const remainderQty = totalQuantity - groups * 2;
      const promoPrice = groups * Number(promo.fixed_amount) + remainderQty * averagePrice;
      discount = totalPrice - promoPrice;
    }

    if (discount > 0) totalDiscount += discount;
  }

  return totalDiscount;
}

function formatPromoLabelAr(promo) {
  const fixed = Number(promo?.fixed_amount) || 0;
  if (promo?.promo_type === "2xMonto" && fixed > 0) {
    return `2x$${fixed.toLocaleString("es-AR")}`;
  }
  return "2x1";
}

/**
 * Promos 2x1 / 2xMonto para los ítems de un pedido local en caja.
 *
 * Mismo criterio que Retiro de NJ (`nj/lib/orders/order-promo-pricing.ts`) y que el cobro de venta
 * nueva en caja (`computeSalePromoGrouping`):
 * - por promo se forman pares completos; lo que sobra paga precio de lista;
 * - una unidad solo entra en una promo si se cargó (`loaded_on`, día AR YYYY-MM-DD) mientras la promo
 *   estaba vigente (start_date..end_date inclusive);
 * - cada unidad entra en una sola promo (se procesan por start_date, luego id);
 * - ítems con precio <= 0 (devoluciones, extras) o sin variante no participan.
 *
 * @param {Array<{key: string, variant_id: string|null, quantity: number, price: number, loaded_on: string}>} items
 * @param {Array<{promotion_id: string, promo_type: string, fixed_amount?: number|null, start_date?: string|null, end_date?: string|null, variant_ids: string[]}>} promos
 * @returns {{discount: number, lines: Array<{promotion_id: string, label: string, groups: number, amount: number, list_price: number}>, coveredQtyByKey: Record<string, number>}}
 */
export function computeLocalOrderPromoPricing(items, promos) {
  const result = { discount: 0, lines: [], coveredQtyByKey: {} };
  const list = Array.isArray(items) ? items : [];
  const promoList = Array.isArray(promos) ? promos : [];
  if (!list.length || !promoList.length) return result;

  const remaining = new Map();
  for (const it of list) {
    const qty = Math.floor(Number(it?.quantity) || 0);
    remaining.set(it.key, qty > 0 ? qty : 0);
  }

  const ordered = [...promoList].sort((a, b) => {
    const da = String(a.start_date || "");
    const db = String(b.start_date || "");
    if (da !== db) return da < db ? -1 : 1;
    return String(a.promotion_id).localeCompare(String(b.promotion_id));
  });

  for (const promo of ordered) {
    const isFixed = promo.promo_type === "2xMonto" && Number(promo.fixed_amount) > 0;
    const is2x1 = promo.promo_type === "2x1";
    if (!isFixed && !is2x1) continue;
    const variantSet = new Set(promo.variant_ids || []);
    if (!variantSet.size) continue;

    const candidates = list.filter((it) => {
      if (!it.variant_id || !variantSet.has(it.variant_id)) return false;
      if (!(Number(it.price) > 0)) return false;
      if ((remaining.get(it.key) || 0) <= 0) return false;
      const day = String(it.loaded_on || "");
      if (!day) return false;
      if (promo.start_date && day < String(promo.start_date)) return false;
      if (promo.end_date && day > String(promo.end_date)) return false;
      return true;
    });

    const eligibleQty = candidates.reduce((s, it) => s + (remaining.get(it.key) || 0), 0);
    const groups = Math.floor(eligibleQty / 2);
    if (groups <= 0) continue;

    let toCover = groups * 2;
    let coveredListPrice = 0;
    let coveredQty = 0;
    const taken = [];
    for (const it of candidates) {
      if (toCover <= 0) break;
      const take = Math.min(remaining.get(it.key) || 0, toCover);
      if (take <= 0) continue;
      taken.push([it.key, take]);
      coveredListPrice += take * Number(it.price);
      coveredQty += take;
      toCover -= take;
    }

    const promoAmount = isFixed
      ? groups * Number(promo.fixed_amount)
      : groups * (coveredListPrice / coveredQty);
    const amount = Math.max(0, Math.round(promoAmount));
    const discount = coveredListPrice - amount;
    // Una promo que no baja el precio de lista no se aplica (nunca cobrar más que lista).
    if (discount <= 0) continue;

    for (const [key, take] of taken) {
      remaining.set(key, (remaining.get(key) || 0) - take);
      result.coveredQtyByKey[key] = (result.coveredQtyByKey[key] || 0) + take;
    }
    result.discount += discount;
    result.lines.push({
      promotion_id: promo.promotion_id,
      label: `${groups} oferta${groups > 1 ? "s" : ""} ${formatPromoLabelAr(promo)}`,
      groups,
      amount,
      list_price: coveredListPrice,
    });
  }

  return result;
}

// Reparto depósito general vs venta (misma prioridad que grilla / RPC).
export function computeWarehouseQtySplitForOrderItem(quantity, stockGeneral, stockVenta) {
  const q = Math.max(0, Number(quantity) || 0);
  const gAvail = Math.max(0, Number(stockGeneral) || 0);
  const vAvail = Math.max(0, Number(stockVenta) || 0);
  let qtyFromVenta = 0;
  let qtyFromGeneral = 0;
  if (vAvail > 0) {
    qtyFromVenta = Math.min(q, vAvail);
    const remaining = q - qtyFromVenta;
    if (remaining > 0 && gAvail > 0) {
      qtyFromGeneral = Math.min(remaining, gAvail);
    }
  } else if (gAvail > 0) {
    qtyFromGeneral = Math.min(q, gAvail);
  }
  return { qty_from_general: qtyFromGeneral, qty_from_venta: qtyFromVenta };
}
