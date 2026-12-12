// admin/orders-ops.js — operaciones de pedido sin DOM (PAU y otros módulos)

import { supabase as supabaseClient } from "../scripts/supabase-client.js?v=m260607";
import { normalizeSize } from "../scripts/utils/size-normalizer.js?v=m260607";
import { hasCatalogPrice, catalogPriceGuardMessage } from "../scripts/utils/price.js?v=m260607";
import {
  computeWarehouseQtySplitForOrderItem,
  countsAsOpenOrderForCustomer,
} from "./orders-domain.js?v=m260607";
import {
  createNewOrder,
  addItemsToExistingOrder,
  resolveQrCodeToOrderItem,
} from "./order-creator.js?v=m260607";

let supabase = supabaseClient;

const OPERATIONAL_ITEM_STATUSES = new Set(["reserved", "picked", "waiting", "missing"]);
// Un pedido a la vez: `closed` (pendiente de envío) cuenta como "abierto" desde
// 2026-07-18 (migración 251). `stock_pending` ya estaba incluido y se deja igual.
// Usado para detectar pedido existente / evitar duplicados (findActiveOrderForCustomer).
const OPEN_ORDER_STATUSES = ["active", "closing_soon", "closed", "stock_pending"];
// Subconjunto usado solo para el chip "en curso" de la lista de clientas — `closed`
// queda afuera para no perder el chip dedicado "Cerrado" (ver getOrderStatusChipForCustomers).
const ACTIVE_STYLE_CHIP_STATUSES = ["active", "closing_soon", "stock_pending"];

/** Nombres en `payment_methods` — mismos que al cerrar en orders.html */
export const ORDER_PAYMENT_METHOD = {
  CONTRA_REEMBOLSO: "Contra Reembolso",
  PAGADO: "Pagado",
};

export const PAU_ORDER_CHIP_LABELS = {
  active: "Pedido",
  picked: "Pedido",
  waiting: "Espera",
  closed: "Cerrado",
  cancelled: "Cancelado",
  sent: "Enviado",
  stock_pending: "Stock pend.",
};

function normStatus(value) {
  return String(value ?? "").trim().toLowerCase();
}

function isValidUUID(uuid) {
  if (typeof uuid !== "string" || !uuid) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid);
}

async function getSb() {
  if (supabase) return supabase;
  if (window.supabase) {
    supabase = window.supabase;
    return supabase;
  }
  const mod = await import("../scripts/supabase-client.js?v=m260607");
  supabase = mod.supabase || window.supabase;
  return supabase;
}

function orderHasOperationalItems(order) {
  const items = Array.isArray(order?.order_items) ? order.order_items : [];
  if (items.length === 0) return false;
  return items.some((item) => OPERATIONAL_ITEM_STATUSES.has(normStatus(item.status)));
}

/** Pedido abierto/operativo del cliente (no duplicar). */
export async function findActiveOrderForCustomer(customerId) {
  if (!isValidUUID(customerId)) return null;
  const sb = await getSb();
  if (!sb) throw new Error("Supabase no disponible");

  const { data, error } = await sb
    .from("orders")
    .select(`
      id,
      order_number,
      status,
      total_amount,
      created_at,
      notes,
      order_items (
        id,
        product_name,
        color,
        size,
        quantity,
        price_snapshot,
        status,
        variant_id
      )
    `)
    .eq("customer_id", customerId)
    .in("status", OPEN_ORDER_STATUSES)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) throw error;
  const rows = (Array.isArray(data) ? data : []).filter(countsAsOpenOrderForCustomer);
  const withItems = rows.find((o) => orderHasOperationalItems(o) || normStatus(o.status) === "active");
  if (withItems) return withItems;
  return rows[0] || null;
}

/** Chip corto para lista de clientas (último pedido relevante). */
export async function getOrderStatusChipForCustomers(customerIds) {
  const map = new Map();
  if (!customerIds?.length) return map;
  const sb = await getSb();
  if (!sb) return map;

  const { data, error } = await sb
    .from("orders")
    .select("id, customer_id, status, order_items(status)")
    .in("customer_id", customerIds)
    .order("created_at", { ascending: false });

  if (error || !Array.isArray(data)) return map;

  for (const cid of customerIds) {
    const orders = data.filter((o) => o.customer_id === cid);
    // Nota: `closed` queda fuera de este chip "en curso" a propósito — un pedido
    // cerrado se ve mejor identificado con su propio chip "Cerrado" (rama de abajo)
    // que mezclado con Pedido/Apartado/Espera, aunque sí cuenta como "abierto" para
    // evitar pedidos duplicados (OPEN_ORDER_STATUSES en findActiveOrderForCustomer).
    const active = orders.find(
      (o) =>
        ACTIVE_STYLE_CHIP_STATUSES.includes(normStatus(o.status)) &&
        (orderHasOperationalItems(o) || normStatus(o.status) === "active")
    );
    if (active) {
      const hasWait = (active.order_items || []).some((i) => normStatus(i.status) === "waiting");
      const allPicked = (active.order_items || []).length > 0 &&
        (active.order_items || []).every((i) => ["picked", "waiting"].includes(normStatus(i.status)));
      let key = "active";
      if (hasWait) key = "waiting";
      else if (allPicked) key = "picked";
      map.set(cid, { label: PAU_ORDER_CHIP_LABELS[key] || "Pedido", tone: key === "waiting" ? "wait" : "active" });
      continue;
    }
    const latest = orders[0];
    if (!latest) continue;
    const st = normStatus(latest.status);
    if (PAU_ORDER_CHIP_LABELS[st]) {
      map.set(cid, {
        label: PAU_ORDER_CHIP_LABELS[st],
        tone: st === "closed" ? "closed" : st === "cancelled" ? "cancelled" : "muted",
      });
    }
  }
  return map;
}

/** Pedido vacío en régimen apartado (misma semántica que order-creator). */
export async function createApartadoOrder(customerId) {
  const existing = await findActiveOrderForCustomer(customerId);
  if (existing) return { order: existing, created: false };

  const result = await createNewOrder(customerId, [], 0, { pau_source: true });
  if (result?.reusedExisting) {
    const order = await findActiveOrderForCustomer(customerId);
    return { order, created: false };
  }
  return { order: result.order, created: true };
}

/**
 * Reparto general/venta por ítem — misma regla que resolveQrCodeToOrderItem / order-creator.
 * El split debe cumplir qty_from_general + qty_from_venta === quantity para rpc_apply_order_stock_deduction.
 */
export async function enrichDraftItemsWithStock(items) {
  await loadWarehouses();
  const sb = await getSb();
  const out = [];
  for (const item of items) {
    if (item.is_special_extra) {
      out.push(item);
      continue;
    }
    const variantId = item.variant_id;
    const size = normalizeSize(item.size);
    if (!variantId || !size) {
      out.push(item);
      continue;
    }
    const q = Number(item.quantity) || 1;
    const existingSplit =
      (Number(item.qty_from_general) || 0) + (Number(item.qty_from_venta) || 0);
    if (existingSplit === q) {
      out.push({ ...item, size });
      continue;
    }

    let stockGeneral = 0;
    let stockVenta = 0;
    if (warehousesCache.general && warehousesCache.ventaPublico) {
      const { data: rows } = await sb
        .from("variant_size_warehouse_stock")
        .select("warehouse_id, stock_qty")
        .eq("variant_id", variantId)
        .eq("size", size)
        .in("warehouse_id", [warehousesCache.general, warehousesCache.ventaPublico]);
      (rows || []).forEach((r) => {
        if (r.warehouse_id === warehousesCache.general) stockGeneral = r.stock_qty || 0;
        if (r.warehouse_id === warehousesCache.ventaPublico) stockVenta = r.stock_qty || 0;
      });
    }
    const split = computeWarehouseQtySplitForOrderItem(q, stockGeneral, stockVenta);
    const hasStock = split.qty_from_general + split.qty_from_venta >= q;
    out.push({
      ...item,
      size,
      qty_from_general: split.qty_from_general,
      qty_from_venta: split.qty_from_venta,
      // Si el admin carga físicamente aunque el inventario en sistema marque 0,
      // persistimos como picked para que el cliente no vea "Sin stock".
      status: hasStock ? item.status || "picked" : "picked",
      admin_confirmed_missing: !hasStock,
    });
  }
  return out;
}

/**
 * Precio efectivo de una variante (lista o oferta activa por color).
 * Usa RPC `get_effective_price` (tabla `color_price_offers`).
 */
export async function getEffectivePrice(variantId) {
  if (!isValidUUID(variantId)) return null;
  const sb = await getSb();
  const { data, error } = await sb.rpc("get_effective_price", {
    p_variant_id: variantId,
  });
  if (error) {
    console.warn("get_effective_price:", error.message);
    return null;
  }
  const n = Number(data);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Mapa variant_id → precio efectivo (oferta por color si aplica).
 */
export async function getEffectivePricesMap(variantIds) {
  const unique = [...new Set((variantIds || []).filter((id) => isValidUUID(id)))];
  const map = new Map();
  if (!unique.length) return map;
  await Promise.all(
    unique.map(async (id) => {
      const price = await getEffectivePrice(id);
      if (price != null) map.set(id, price);
    })
  );
  return map;
}

/**
 * Ofertas por color + promociones 2x1/2xMonto sobre ítems de un pedido.
 * Misma regla que `orders.js` / `public-sales.js`:
 * - 2xMonto: suma cantidades de TODOS los productos/variantes de la promo;
 *   groups = floor(qty / 2); cobrar groups * fixed_amount.
 * - Promos tienen prioridad sobre ofertas por color.
 */
export async function computeOffersAndPromotionsForItems(items) {
  const empty = {
    offers: [],
    promotions: [],
    totalDiscount: 0,
    itemOffers: new Map(),
    itemPromos: new Map(),
    subtotal: 0,
    payable: 0,
  };

  const list = (items || []).filter(
    (item) => normStatus(item?.status) !== "cancelled"
  );
  if (!list.length) return empty;

  const subtotal = list.reduce(
    (sum, item) =>
      sum + (Number(item.price_snapshot) || 0) * (Number(item.quantity) || 0),
    0
  );

  const variantIds = [];
  const itemVariantMap = new Map();

  for (const item of list) {
    const variantId = item.variant_id;
    if (!variantId) continue;
    variantIds.push(variantId);
    if (!itemVariantMap.has(variantId)) itemVariantMap.set(variantId, []);
    itemVariantMap.get(variantId).push(item);
  }

  if (variantIds.length === 0) {
    return { ...empty, subtotal, payable: subtotal };
  }

  const sb = await getSb();
  const { data: promotionsData, error: promotionsError } = await sb.rpc(
    "get_active_promotions_for_variants",
    { p_variant_ids: variantIds }
  );
  const promotions = promotionsError ? [] : promotionsData || [];

  const itemOffersMap = new Map();
  const itemPromosMap = new Map();
  const validPromotions = new Map();

  for (const promo of promotions) {
    const variantIdsInPromo = promo.variant_ids || [];
    const itemsInPromo = [];
    for (const variantId of variantIdsInPromo) {
      itemsInPromo.push(...(itemVariantMap.get(variantId) || []));
    }
    if (!itemsInPromo.length) continue;

    let totalQuantity = 0;
    for (const item of itemsInPromo) totalQuantity += item.quantity || 0;

    const groups = Math.floor(totalQuantity / 2);
    if (groups <= 0) continue;

    const promoText =
      promo.promo_type === "2x1"
        ? "2x1"
        : promo.promo_type === "2xMonto" && promo.fixed_amount
          ? `2x$${promo.fixed_amount}`
          : null;
    if (!promoText) continue;

    validPromotions.set(promo, { promoText, itemsInPromo, totalQuantity });
    for (const item of itemsInPromo) {
      itemPromosMap.set(item.id, promoText);
    }
  }

  const today = new Date().toISOString().split("T")[0];
  for (const item of list) {
    if (!item?.id || itemPromosMap.has(item.id)) continue;
    if (!item.product_name || !item.color) continue;

    const { data: productData } = await sb
      .from("products")
      .select("id")
      .eq("name", item.product_name)
      .in("status", ["active", "pending_stock", "draft"])
      .limit(1)
      .maybeSingle();
    if (!productData) continue;

    const { data: offerData } = await sb
      .from("color_price_offers")
      .select("offer_price")
      .eq("product_id", productData.id)
      .eq("color", item.color)
      .eq("status", "active")
      .lte("start_date", today)
      .gte("end_date", today)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!offerData) continue;

    const originalPrice = Number(item.price_snapshot) || 0;
    const offerPrice = Number(offerData.offer_price) || 0;
    if (offerPrice <= 0) continue;

    itemOffersMap.set(item.id, {
      offerPrice,
      originalPrice,
      promoText: "🔥 Oferta",
    });
  }

  let totalDiscount = 0;
  const appliedPromotions = new Map();

  for (const [promo, promoData] of validPromotions.entries()) {
    const { itemsInPromo, totalQuantity } = promoData;
    let totalPrice = 0;
    for (const item of itemsInPromo) {
      totalPrice +=
        (Number(item.quantity) || 0) * (Number(item.price_snapshot) || 0);
    }
    const groups = Math.floor(totalQuantity / 2);
    const averagePrice = totalQuantity > 0 ? totalPrice / totalQuantity : 0;
    let discount = 0;
    if (promo.promo_type === "2x1") {
      discount = groups * averagePrice;
    } else if (promo.promo_type === "2xMonto" && promo.fixed_amount) {
      // Ítems que no completan un par de 2 pagan precio normal (no entran en el descuento).
      const remainderQty = totalQuantity - groups * 2;
      const chargedAmount =
        groups * Number(promo.fixed_amount) + remainderQty * averagePrice;
      discount = totalPrice - chargedAmount;
    }
    if (discount > 0) totalDiscount += discount;

    const promoKey =
      promo.promo_type === "2x1" ? "2x1" : `2x$${promo.fixed_amount}`;
    if (!appliedPromotions.has(promoKey)) {
      appliedPromotions.set(promoKey, { count: 0, discount: 0, groups: 0 });
    }
    const info = appliedPromotions.get(promoKey);
    info.count += totalQuantity;
    info.discount += Math.max(0, discount);
    info.groups += groups;
  }

  for (const [itemId, offerInfo] of itemOffersMap.entries()) {
    const item = list.find((i) => i.id === itemId);
    if (!item) continue;
    const delta = offerInfo.originalPrice - offerInfo.offerPrice;
    if (delta > 0) {
      totalDiscount += delta * (Number(item.quantity) || 0);
    }
  }

  const payable = subtotal - totalDiscount;

  return {
    offers: Array.from(itemOffersMap.values()),
    promotions: Array.from(appliedPromotions.entries()).map(([type, info]) => ({
      type,
      ...info,
    })),
    totalDiscount,
    itemOffers: itemOffersMap,
    itemPromos: itemPromosMap,
    subtotal,
    payable,
  };
}

/**
 * Recalcula `orders.total_amount` aplicando ofertas por color + promos 2x.
 * Llamar tras agregar/quitar ítems desde PAU.
 */
export async function recalculateOrderTotalWithOffersAndPromos(orderId) {
  if (!isValidUUID(orderId)) return null;
  const order = await fetchOrderById(orderId);
  if (!order) return null;

  const breakdown = await computeOffersAndPromotionsForItems(
    order.order_items || []
  );
  const sb = await getSb();
  const { error } = await sb
    .from("orders")
    .update({ total_amount: breakdown.payable })
    .eq("id", orderId);
  if (error) throw error;

  order.total_amount = breakdown.payable;
  return { order, breakdown };
}

export async function addItemsToOrder(orderId, items) {
  if (!items?.length) {
    return { success: true, skipped: true };
  }
  for (const item of items) {
    if (item.is_special_extra) continue;
    if (!hasCatalogPrice(item.price_snapshot)) {
      throw new Error(catalogPriceGuardMessage(item.product_name));
    }
  }
  const enriched = await enrichDraftItemsWithStock(items);
  await addItemsToExistingOrder(orderId, enriched, null, {});
  await recalculateOrderTotalWithOffersAndPromos(orderId);
  const refreshed = await fetchOrderById(orderId);
  return { success: true, order: refreshed };
}

export async function fetchOrderById(orderId) {
  const sb = await getSb();
  const { data, error } = await sb
    .from("orders")
    .select(`
      id,
      order_number,
      status,
      total_amount,
      customer_id,
      order_items (
        id,
        product_name,
        color,
        size,
        quantity,
        price_snapshot,
        status,
        variant_id
      )
    `)
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function loadPaymentMethods() {
  const sb = await getSb();
  const { data, error } = await sb
    .from("payment_methods")
    .select("id, name")
    .order("name", { ascending: true });
  if (error) return [];
  return data || [];
}

/** Cierre a cerrados — mismo RPC que orders.js */
export async function closeOrder(orderId, paymentMethod) {
  if (!paymentMethod) {
    throw new Error("Seleccioná un método de pago.");
  }
  const sb = await getSb();
  const { error } = await sb.rpc("rpc_close_order", {
    p_order_id: orderId,
    p_payment_method: paymentMethod,
  });
  if (error) throw error;
  return fetchOrderById(orderId);
}

/** Copia clienta y pedido a venta al público — mismo RPC que orders.js `sendOrderToLocal`. */
export async function sendOrderToLocal(orderId) {
  if (!isValidUUID(orderId)) {
    throw new Error("Pedido inválido");
  }
  const sb = await getSb();
  const { data, error } = await sb.rpc("rpc_send_order_to_local", {
    p_order_id: orderId,
  });
  if (error) throw error;
  return data;
}

/** Quitar ítem del pedido; opcionalmente devolver stock (default true). */
export async function removeOrderItemRestoreStock(orderItemId, options = {}) {
  if (!isValidUUID(orderItemId)) {
    throw new Error("Ítem inválido");
  }
  const sb = await getSb();
  if (!sb) throw new Error("Supabase no disponible");

  const restoreStock = options.restoreStock !== false;
  const { data, error } = await sb.rpc("rpc_remove_order_item_restore_stock", {
    p_order_item_id: orderItemId,
    p_restore_stock: restoreStock,
  });
  if (error) throw error;
  if (!data || data.ok !== true) {
    throw new Error("No se pudo quitar el producto del pedido");
  }
  // Tras quitar una línea, las promos 2x pueden dejar de aplicar (o aplicar menos grupos).
  if (!data.order_deleted && data.order_id) {
    try {
      await recalculateOrderTotalWithOffersAndPromos(data.order_id);
    } catch (e) {
      console.warn("No se pudo recalcular total tras quitar ítem:", e);
    }
  }
  return data;
}

/**
 * Pregunta si el producto vuelve al stock al quitarlo.
 * @returns {Promise<boolean|null>} true=reingresa, false=no, null=canceló
 */
export async function askRestoreStockOnRemove({ productLabel, defaultRestore = true, adminConfirmedMissing = false } = {}) {
  const label = String(productLabel || "este producto").trim() || "este producto";
  const hint = adminConfirmedMissing
    ? "\n\n(Se agregó con confirmación sin stock: por defecto no debería volver.)"
    : "";
  const first = confirm(`¿Quitar ${label} del pedido?${hint}`);
  if (!first) return null;

  const msg = defaultRestore
    ? `¿${label} vuelve al stock físico?\n\nAceptar = SÍ vuelve\nCancelar = NO vuelve`
    : `¿${label} vuelve al stock físico?\n\nSe recomienda NO (agregado sin stock).\n\nAceptar = SÍ vuelve\nCancelar = NO vuelve`;
  return confirm(msg);
}

export { resolveQrCodeToOrderItem };

let warehousesCache = { general: null, ventaPublico: null };

async function loadWarehouses() {
  if (warehousesCache.general && warehousesCache.ventaPublico) return warehousesCache;
  const sb = await getSb();
  const { data } = await sb.from("warehouses").select("id, code");
  (data || []).forEach((w) => {
    if (w.code === "general") warehousesCache.general = w.id;
    if (w.code === "venta-publico") warehousesCache.ventaPublico = w.id;
  });
  return warehousesCache;
}

/** Productos agrupados para picker manual PAU (nombre → colores → talles). */
function escapeIlikeTerm(raw) {
  return String(raw || "").replace(/[%_]/g, "");
}

function escapeRegExp(raw) {
  return String(raw || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Match de código corto (ej. "53") sin arrastrar "353"/"553"/"R2553".
 * - Exacto o prefijo sin más dígitos a continuación.
 * - O el término aparece como token (borde no alfanumérico) sin dígito después.
 */
export function productNameMatchesManualTerm(name, term) {
  const n = String(name || "").trim().toLowerCase();
  const t = String(term || "").trim().toLowerCase();
  if (!n || !t) return false;
  if (n === t) return true;

  if (n.startsWith(t)) {
    const next = n[t.length];
    if (next == null) return true;
    if (/^\d+$/.test(t) && /\d/.test(next)) return false;
    return true;
  }

  // Permite prefijo de letras (Z53, CR53) pero no dígitos previos (353, R2553).
  const re = new RegExp(`(^|[^0-9])${escapeRegExp(t)}(?![0-9])`, "i");
  return re.test(n);
}

function rankManualProductHits(products, term) {
  const t = String(term || "").trim().toLowerCase();
  return [...products].sort((a, b) => {
    const aName = String(a.product_name || a.name || "").trim().toLowerCase();
    const bName = String(b.product_name || b.name || "").trim().toLowerCase();
    const aExact = aName === t;
    const bExact = bName === t;
    if (aExact !== bExact) return aExact ? -1 : 1;
    const aStartsClean =
      aName.startsWith(t) && (aName.length === t.length || !/\d/.test(aName[t.length] || ""));
    const bStartsClean =
      bName.startsWith(t) && (bName.length === t.length || !/\d/.test(bName[t.length] || ""));
    if (aStartsClean !== bStartsClean) return aStartsClean ? -1 : 1;
    if (aName.length !== bName.length) return aName.length - bName.length;
    return aName.localeCompare(bName);
  });
}

/**
 * Paso 1 del picker manual PAU: solo id + nombre (rápido).
 * No carga talles ni stock: eso va en loadManualProductGroup al elegir producto.
 */
export async function searchProductsGroupedByPrefix(prefix) {
  const term = String(prefix || "").trim();
  if (term.length < 2) return [];
  const sb = await getSb();
  const escaped = escapeIlikeTerm(term);
  if (!escaped) return [];

  const statusFilter = ["active", "pending_stock", "draft"];
  const { data: prefixRows, error } = await sb
    .from("products")
    .select("id, name")
    .ilike("name", `${escaped}%`)
    .in("status", statusFilter)
    .limit(40);

  if (error) throw error;

  const byId = new Map();
  for (const row of prefixRows || []) {
    if (!row?.id) continue;
    if (!productNameMatchesManualTerm(row.name, term)) continue;
    byId.set(row.id, {
      product_id: row.id,
      product_name: row.name,
      variants: null,
    });
  }

  // Códigos tipo Z53 / CR53: el nombre no empieza con el término.
  // Contains acotado + filtro de borde evita 353/553 y listas enormes.
  if (term.length <= 6) {
    const { data: containsRows, error: containsError } = await sb
      .from("products")
      .select("id, name")
      .ilike("name", `%${escaped}%`)
      .in("status", statusFilter)
      .limit(60);
    if (containsError) throw containsError;
    for (const row of containsRows || []) {
      if (!row?.id || byId.has(row.id)) continue;
      if (!productNameMatchesManualTerm(row.name, term)) continue;
      byId.set(row.id, {
        product_id: row.id,
        product_name: row.name,
        variants: null,
      });
    }
  }

  return rankManualProductHits([...byId.values()], term).slice(0, 15);
}

/**
 * Paso 2 del picker manual: colores + talles del producto elegido (1–2 queries).
 * El stock de depósito se calcula recién al pasar al borrador (enrichDraftItemsWithStock).
 */
export async function loadManualProductGroup(productId) {
  if (!isValidUUID(productId)) {
    throw new Error("Producto inválido");
  }
  const sb = await getSb();
  const { data: product, error } = await sb
    .from("products")
    .select(
      `
      id,
      name,
      product_variants (
        id,
        color,
        price,
        sku,
        active,
        variant_sizes (
          size,
          sku
        )
      )
    `
    )
    .eq("id", productId)
    .maybeSingle();

  if (error) throw error;
  if (!product) throw new Error("Producto no encontrado");

  const variants = [];
  for (const v of product.product_variants || []) {
    if (!v?.id) continue;
    if (v.active === false) continue;
    const sizes = (v.variant_sizes || [])
      .map((s) => ({ size: normalizeSize(s.size), sku: s.sku }))
      .filter((s) => s.size);
    if (!sizes.length) continue;
    variants.push({
      variant_id: v.id,
      color: v.color || "—",
      price_snapshot: v.price,
      sizes,
    });
  }

  if (!variants.length) {
    throw new Error("El producto no tiene colores/talles cargados");
  }

  const effectiveMap = await getEffectivePricesMap(
    variants.map((v) => v.variant_id)
  );
  for (const v of variants) {
    const effective = effectiveMap.get(v.variant_id);
    if (effective != null) v.price_snapshot = effective;
  }

  return {
    product_id: product.id,
    product_name: product.name,
    variants,
  };
}

/** Búsqueda manual por prefijo de nombre (no contains en medio). */
export async function searchProductsByPrefix(prefix) {
  const term = String(prefix || "").trim();
  if (term.length < 2) return [];
  const sb = await getSb();
  await loadWarehouses();

  const { data: products, error } = await sb
    .from("products")
    .select(`
      id,
      name,
      product_variants (
        id,
        color,
        price,
        active
      )
    `)
    .ilike("name", `${term.replace(/[%_]/g, "")}%`)
    .in("status", ["active", "pending_stock", "draft"])
    .limit(15);

  if (error) throw error;

  const results = [];
  for (const product of products || []) {
    for (const v of product.product_variants || []) {
      if (!v?.id) continue;
      const { data: sizesData } = await sb
        .from("variant_sizes")
        .select("size, sku")
        .eq("variant_id", v.id);

      const sizes = (sizesData || []).map((s) => ({
        size: normalizeSize(s.size),
        sku: s.sku,
      })).filter((s) => s.size);

      const skuPrefix = sizes.some((s) => String(s.sku || "").toLowerCase().startsWith(term.toLowerCase()));
      const nameMatches = String(product.name || "").toLowerCase().startsWith(term.toLowerCase());
      if (!nameMatches && !skuPrefix) continue;

      for (const s of sizes.length ? sizes : [{ size: null, sku: null }]) {
        if (s.sku && !String(s.sku).toLowerCase().startsWith(term.toLowerCase()) && !nameMatches) continue;
        results.push({
          product_name: product.name,
          color: v.color,
          size: s.size,
          sku: s.sku,
          price_snapshot: v.price,
          variant_id: v.id,
          quantity: 1,
          status: "picked",
        });
      }
    }
  }

  const effectiveMap = await getEffectivePricesMap(
    results.map((r) => r.variant_id)
  );
  for (const row of results) {
    const effective = effectiveMap.get(row.variant_id);
    if (effective != null) row.price_snapshot = effective;
  }

  return results.slice(0, 40);
}

/** Fusiona ítems iguales en draft (variante + talle + estado). */
export function mergeDraftItem(draft, item) {
  const key = `${item.variant_id}|${normalizeSize(item.size)}|${item.status}`;
  const idx = draft.findIndex(
    (d) =>
      d.variant_id === item.variant_id &&
      normalizeSize(d.size) === normalizeSize(item.size) &&
      d.status === item.status
  );
  if (idx >= 0) {
    draft[idx].quantity += item.quantity || 1;
    delete draft[idx].qty_from_general;
    delete draft[idx].qty_from_venta;
    return draft;
  }
  draft.push({ ...item, quantity: item.quantity || 1 });
  return draft;
}
