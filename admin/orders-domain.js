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

function nonNegNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Extras de precio de un pedido cerrado (envío, descuento, extras).
 *
 * El costo de Correo Argentino se guarda en `orders.correo_shipping_cost`
 * (`rpc_set_correo_shipping_cost`), no en `notes.shipping`. Ticket, tarjeta,
 * detalle y rótulo deben usar esta lectura unificada.
 */
export function parseClosedOrderPricingExtras(order) {
  const notes = parseOrderNotesObject(order?.notes);
  const fromNotesShipping = nonNegNumber(notes.shipping ?? notes.shipping_cost);
  const fromColumnShipping = nonNegNumber(order?.shipping_amount);
  const fromCorreoShipping = nonNegNumber(order?.correo_shipping_cost);

  return {
    shippingAmount: Math.max(fromNotesShipping, fromColumnShipping, fromCorreoShipping),
    discountAmount: nonNegNumber(notes.discount ?? order?.discount_amount),
    extrasAmount: nonNegNumber(notes.extras_amount ?? order?.extras_amount),
    extrasPercentage: nonNegNumber(notes.extras_percentage ?? order?.extras_percentage),
  };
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

const PROMO_TIMEZONE = "America/Argentina/Buenos_Aires";

/** Total de pedido: pesos enteros, siempre hacia abajo a la decena (48857 → 48850). */
export function floorOrderTotalAr(value) {
  const amount = Number(value) || 0;
  if (amount <= 0) return 0;
  return Math.floor(amount / 10) * 10;
}

function promoItemKey(item, index) {
  if (item?.id != null && String(item.id).trim()) return String(item.id);
  return `idx:${index}`;
}

function promoLoadedOn(createdAt) {
  if (!createdAt) return null;
  const raw = String(createdAt);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw.slice(0, 10);
  return date.toLocaleDateString("en-CA", { timeZone: PROMO_TIMEZONE });
}

function promoItemEligibleForDates(item, promo) {
  const start = promo?.start_date ? String(promo.start_date).slice(0, 10) : "";
  const end = promo?.end_date ? String(promo.end_date).slice(0, 10) : "";
  if (!start || !end) return true;
  const loaded = promoLoadedOn(item?.promo_loaded_on || item?.created_at);
  if (!loaded) return true;
  return loaded >= start && loaded <= end;
}

/**
 * Descuento 2x1/2xMonto de un pedido. Pares completos; el sobrante paga su propio
 * precio. Cada unidad entra en una sola promo. El orden de cobertura es
 * created_at, id, igual que fn_order_promo_discount.
 *
 * @param {Array<{id?: string, variant_id: string, quantity: number, created_at?: string}>} items
 * @param {Array<{promotion_id: string, variant_ids: string[], promo_type: string, fixed_amount?: number, start_date?: string, end_date?: string}>} promotions
 * @param {(item: object) => number} getUnitPrice
 * @returns {number} descuento total (positivo) a restar del subtotal bruto
 */
export function computeOrderItemsPromoDiscount(items, promotions, getUnitPrice) {
  if (!Array.isArray(items) || items.length === 0 || !Array.isArray(promotions) || promotions.length === 0) {
    return 0;
  }

  const lines = items
    .map((item, index) => ({
      item,
      key: promoItemKey(item, index),
      index,
      variantId: item?.variant_id != null ? String(item.variant_id) : "",
      remaining: Number(item?.quantity) || 0,
      price: Number(getUnitPrice(item)) || 0,
      createdAt: item?.created_at ? String(item.created_at) : "",
    }))
    .filter((line) => line.variantId && line.remaining > 0 && line.price > 0)
    // Misma cobertura que fn_order_promo_discount: created_at, id.
    // El índice solo desempata borradores de PAU que todavía no tienen id.
    .sort((a, b) => {
      const createdCmp = a.createdAt.localeCompare(b.createdAt);
      if (createdCmp !== 0) return createdCmp;
      const aHasId = a.item?.id != null && String(a.item.id).trim() !== "";
      const bHasId = b.item?.id != null && String(b.item.id).trim() !== "";
      if (aHasId && bHasId) {
        const idCmp = String(a.item.id).localeCompare(String(b.item.id));
        if (idCmp !== 0) return idCmp;
      }
      return a.index - b.index;
    });

  if (lines.length === 0) return 0;

  const orderedPromos = [...promotions].sort((a, b) => {
    const startCmp = String(a?.start_date || "").localeCompare(String(b?.start_date || ""));
    if (startCmp !== 0) return startCmp;
    return String(a?.promotion_id || "").localeCompare(String(b?.promotion_id || ""));
  });

  let totalDiscount = 0;

  for (const promo of orderedPromos) {
    const variantIds = new Set((promo?.variant_ids || []).map((id) => String(id)));
    if (variantIds.size === 0) continue;

    let eligibleQty = 0;
    for (const line of lines) {
      if (line.remaining <= 0) continue;
      if (!variantIds.has(line.variantId)) continue;
      if (!promoItemEligibleForDates(line.item, promo)) continue;
      eligibleQty += line.remaining;
    }

    const pairs = Math.floor(eligibleQty / 2);
    if (pairs < 1) continue;

    let toCover = pairs * 2;
    let covered = 0;
    for (const line of lines) {
      if (toCover <= 0) break;
      if (line.remaining <= 0) continue;
      if (!variantIds.has(line.variantId)) continue;
      if (!promoItemEligibleForDates(line.item, promo)) continue;
      const take = Math.min(line.remaining, toCover);
      covered += take * line.price;
      line.remaining -= take;
      toCover -= take;
    }
    if (toCover > 0) continue;

    let promoPrice = 0;
    if (promo.promo_type === "2x1") {
      promoPrice = Math.round(covered / 2);
    } else if (promo.promo_type === "2xMonto" && Number(promo.fixed_amount) > 0) {
      promoPrice = Math.round(pairs * Number(promo.fixed_amount));
    } else {
      continue;
    }

    totalDiscount += Math.max(0, covered - promoPrice);
  }

  return Math.max(0, Math.round(totalDiscount * 100) / 100);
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
