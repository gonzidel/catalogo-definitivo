import { normalizeSize } from "@/lib/utils/size-normalizer";
import { isLocalPickupTransport } from "@/lib/transport/shipping-helpers";
import type { AdminOrder, AdminOrderItem } from "@/types/orders";

export function isManualMissingOrderItem(item: AdminOrderItem | null | undefined): boolean {
  const status = String(item?.status || "").trim().toLowerCase();
  return status === "missing" && Boolean(item?.admin_confirmed_missing);
}

export function isPickedManualConfirmed(item: AdminOrderItem | null | undefined): boolean {
  const status = String(item?.status || "").trim().toLowerCase();
  return status === "picked" && Boolean(item?.admin_confirmed_missing);
}

/** Hay fuentes trazadas: al quitar, el servidor podría reingresar stock. */
export function itemHasRestorableStockSources(item: AdminOrderItem | null | undefined): boolean {
  const sources = item?.order_item_stock_sources || [];
  return sources.some((s) => Number(s?.qty || 0) > 0);
}

/**
 * Al quitar un ítem con fuentes: default de "¿vuelve al stock?".
 * Si se agregó con confirmación sin stock (admin_confirmed_missing), default No.
 */
export function defaultRestoreStockOnRemove(item: AdminOrderItem | null | undefined): boolean {
  if (!item) return true;
  if (Boolean(item.admin_confirmed_missing)) return false;
  return true;
}

export function parseOrderNotesObject(rawNotes: string | null | undefined): Record<string, unknown> {
  if (!rawNotes) return {};
  try {
    const parsed = JSON.parse(String(rawNotes));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return {};
}

/** La clienta presionó "Enviar pedido" con ítems todavía reservados/en espera. */
export function wantsCustomerClose(order: Pick<AdminOrder, "notes"> | null | undefined): boolean {
  return Boolean(parseOrderNotesObject(order?.notes)?.customer_requested_close);
}

export interface StockPendingConflict {
  variant_id: string;
  size: string;
  available: number;
  requested: number;
}

/** Corte de red / timeout: no es un choque de stock (disponible < solicitado). */
export function isTransientNetworkError(err: unknown): boolean {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name || "") : "";
  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err && typeof err === "object" && "message" in err
          ? String((err as { message?: unknown }).message || "")
          : String(err || "");
  if (name === "AbortError") return true;
  if (/failed to fetch|networkerror|network request failed|load failed|fyl_timeout|err_network|err_internet|failed to load/i.test(message)) {
    return true;
  }
  return name === "TypeError" && /fetch|network|failed|load/i.test(message);
}

export function isNetworkStockPendingReason(rawReason: string | null | undefined): boolean {
  return isTransientNetworkError(String(rawReason || "").trim());
}

export function parseStockPendingReasonConflict(rawReason: string | null | undefined): StockPendingConflict | null {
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

export function describeStockPendingConflict(
  order: AdminOrder,
  parsedConflict: StockPendingConflict | null,
  fallbackReason = ""
): string {
  if (!parsedConflict?.variant_id) return fallbackReason || "Conflicto de stock sin detalle.";
  const items = Array.isArray(order?.order_items) ? order.order_items : [];
  const targetItem = items.find((item) => {
    const sameVariant = String(item?.variant_id || "") === String(parsedConflict.variant_id);
    const sameSize = normalizeSize(item?.size || "") === parsedConflict.size;
    return sameVariant && sameSize;
  });
  if (!targetItem) return fallbackReason || "Conflicto de stock sin detalle.";
  const productLabel = [
    targetItem.product_name || "Producto",
    targetItem.color || "-",
    targetItem.size || "-",
  ].join(" · ");
  return `${productLabel} | Disponible: ${parsedConflict.available} · Solicitado: ${parsedConflict.requested}`;
}

export function formatPriceAr(amount: number | null | undefined): string {
  const n = Number(amount) || 0;
  return `$${n.toLocaleString("es-AR", { maximumFractionDigits: 0 })}`;
}

/**
 * Total de pedido en pesos enteros, siempre hacia abajo a la decena.
 * 48857 → 48850. 86642.86 → 86640. Un monto ya múltiplo de 10 no cambia.
 */
export function floorOrderTotalAr(amount: number | null | undefined): number {
  const n = Number(amount);
  if (!Number.isFinite(n) || n === 0) return 0;
  if (n < 0) return n;
  return Math.floor(n / 10) * 10;
}

export function formatOrderTotalAr(amount: number | null | undefined): string {
  return formatPriceAr(floorOrderTotalAr(amount));
}

export function getOrderItemLineTotal(item: {
  price_snapshot?: number | null;
  quantity?: number | null;
}): number {
  return (Number(item.price_snapshot) || 0) * (Number(item.quantity) || 0);
}

export function normalizePhoneDigitsForMatch(text: string | null | undefined): string {
  let d = String(text || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("54") && d.length > 10) d = d.slice(2);
  if (d.startsWith("0")) d = d.slice(1);
  return d;
}

/** Nacional AR (10 dígitos) para wa.me/549…, sin duplicar el 9 de celular. */
export function toArgentinaWhatsAppNationalDigits(
  phone: string | null | undefined
): string {
  let d = String(phone || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("54") && d.length > 10) d = d.slice(2);
  if (d.startsWith("0")) d = d.slice(1);
  while (d.startsWith("9") && d.length > 10) d = d.slice(1);
  return d;
}

export function buildWhatsAppUrl(
  phone: string | null | undefined,
  text?: string | null
): string | null {
  const digits = toArgentinaWhatsAppNationalDigits(phone);
  if (!digits || digits.length < 8) return null;
  const base = `https://wa.me/549${digits}`;
  const msg = String(text || "").trim();
  if (!msg) return base;
  return `${base}?text=${encodeURIComponent(msg)}`;
}

export function getOrderDisplayNumber(order: AdminOrder): string {
  if (order.order_number) return String(order.order_number);
  return order.id.slice(0, 8);
}

export function getCustomerFromOrder(order: AdminOrder) {
  const c = order.customers;
  if (Array.isArray(c)) return c[0] ?? null;
  return c ?? null;
}

export function getDaysSinceCreation(createdAt: string): number {
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) return 0;
  return Math.floor((Date.now() - createdMs) / (1000 * 60 * 60 * 24));
}

export function getTransportBadgeClass(transportName: string | null | undefined): string {
  const key = String(transportName || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (key === "correo argentino") return "order-card-transport--correo-argentino";
  if (key === "sede") return "order-card-transport--sede";
  if (key === "credifin") return "order-card-transport--credifin";
  if (key === "via cargo" || key === "via carlo") return "order-card-transport--via-cargo";
  if (key === "mym") return "order-card-transport--mym";
  if (key === "snaider") return "order-card-transport--snaider";
  if (key.includes("retira") || key.includes("local")) return "order-card-transport--retira-local";
  return "order-card-transport--default";
}

export function getSourceIcon(source: string | null | undefined): string {
  return String(source || "").trim().toLowerCase() === "admin" ? "💬" : "🌐";
}

/** Pedidos hechos por la clienta (dashboard/catálogo). Default en DB: customer. */
export function isCustomerSourcedOrder(order: { source?: string | null } | null | undefined): boolean {
  const s = String(order?.source || "").trim().toLowerCase();
  if (!s) return true;
  return s !== "admin" && s !== "pau" && !s.startsWith("admin/") && !s.startsWith("nj/admin");
}

export const ADMIN_ENABLE_24H_USES_KEY = "admin_enable_24h_uses";

export function applyOrderNotesPatch(
  rawNotes: string | null | undefined,
  patch: Record<string, unknown>
): string {
  const obj = parseOrderNotesObject(rawNotes);
  return JSON.stringify({ ...obj, ...patch });
}

export function formatOrderNotesExtras(order: AdminOrder): string[] {
  const notes = parseOrderNotesObject(order.notes);
  const lines: string[] = [];

  const shipping = Number(notes.shipping ?? notes.shipping_cost ?? 0);
  const discount = Number(notes.discount ?? 0);
  const extrasAmount = Number(notes.extras_amount ?? notes.extras ?? 0);
  const extrasPercentage = Number(notes.extras_percentage ?? 0);
  const extrasLabel = resolveExtrasDisplayName({
    extras_label: String(notes.extras_label ?? notes.extras_name ?? ""),
  });

  if (shipping > 0) lines.push(`Envío: ${formatPriceAr(shipping)}`);
  if (discount > 0) lines.push(`Descuento: -${formatPriceAr(discount)}`);
  if (extrasAmount > 0) lines.push(`${extrasLabel}: ${formatPriceAr(extrasAmount)}`);

  if (extrasPercentage > 0) {
    const subtotal = (order.order_items || []).reduce((sum, item) => {
      const price = Number(item.price_snapshot) || 0;
      const qty = Number(item.quantity) || 0;
      return sum + price * qty;
    }, 0);
    lines.push(
      `${extrasLabel} (${extrasPercentage}%): ${formatPriceAr((subtotal * extrasPercentage) / 100)}`
    );
  }

  return lines;
}

export interface OrderNotesExtras {
  shipping: number;
  discount: number;
  extras_amount: number;
  extras_percentage: number;
  /** Nombre/motivo del extra fijo ($). Vacío → se muestra "Extra". */
  extras_label: string;
}

export function resolveExtrasDisplayName(
  notesExtras: Pick<OrderNotesExtras, "extras_label"> | { extras_label?: string }
): string {
  const label = String(notesExtras.extras_label || "").trim();
  return label || "Extra";
}

export function getEnable24hUsesFromOrder(order: AdminOrder): number {
  const notes = parseOrderNotesObject(order.notes);
  const n = Number(notes[ADMIN_ENABLE_24H_USES_KEY] || 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function parseOrderNotesExtrasValues(
  rawNotes: string | null | undefined
): OrderNotesExtras {
  const notes = parseOrderNotesObject(rawNotes);
  return {
    shipping: Math.max(0, Number(notes.shipping ?? notes.shipping_cost ?? 0) || 0),
    discount: Math.max(0, Number(notes.discount ?? 0) || 0),
    extras_amount: Math.max(0, Number(notes.extras_amount ?? notes.extras ?? 0) || 0),
    extras_percentage: Math.max(0, Number(notes.extras_percentage ?? 0) || 0),
    extras_label: String(notes.extras_label ?? notes.extras_name ?? "").trim(),
  };
}

export function isSpecialExtraItem(item: {
  variant_id?: string | null;
  color?: string | null;
  size?: string | null;
  is_special_extra?: boolean | null;
} | null | undefined): boolean {
  if (!item) return false;
  if (item.is_special_extra === true) return true;
  return !item.variant_id && !item.color && !item.size;
}

export function normalizeOrderItemStatus(status: unknown): string {
  return String(status ?? "reserved").trim().toLowerCase();
}

export function isPickedOrderItem(item: AdminOrderItem): boolean {
  if (isSpecialExtraItem(item)) return false;
  return normalizeOrderItemStatus(item.status) === "picked";
}

export function isReservedOrderItem(item: AdminOrderItem): boolean {
  return normalizeOrderItemStatus(item.status) === "reserved";
}

export function isAwaitingApartadoOrderItem(item: AdminOrderItem): boolean {
  return normalizeOrderItemStatus(item.status) === "awaiting_apartado";
}

/** Ítem pendiente de apartado físico en admin (zona local stock diferido). */
export function isPendingApartadoOrderItem(item: AdminOrderItem): boolean {
  const st = normalizeOrderItemStatus(item.status);
  return st === "awaiting_apartado" || st === "reserved";
}

export function isWaitingOrderItem(item: AdminOrderItem): boolean {
  return normalizeOrderItemStatus(item.status) === "waiting";
}

export function isCancelledOrderItem(item: AdminOrderItem): boolean {
  return normalizeOrderItemStatus(item.status) === "cancelled";
}

export function getCancelledOrderItems(order: AdminOrder): AdminOrderItem[] {
  return (order.order_items || []).filter(isCancelledOrderItem);
}

/**
 * Ítems del pedido para listados operativos (Cerrados, Editar, totales visuales).
 * Excluye cancelados: el conteo/monto ya los ignora; mostrarlos genera filas
 * fantasma (A56961: 220 Negro 36 cancelado + re-agregado picked).
 * Los cancelados pendientes de devolver stock se listan aparte (banner Cancelados).
 */
export function getOperationalDisplayOrderItems(order: AdminOrder): AdminOrderItem[] {
  return (order.order_items || []).filter((item) => !isCancelledOrderItem(item));
}

export function orderHasCancelledItems(order: AdminOrder): boolean {
  return getCancelledOrderItems(order).length > 0;
}

/**
 * Un ítem cancelado necesita que el admin confirme la devolución física de stock
 * cuando todavía hay `order_item_stock_sources` con qty > 0.
 *
 * Eso queda cuando se canceló un ítem ya "picked"/Apartado: rpc_cancel_order_item
 * NO restaura stock en ese caso. Si se canceló en "reserved" o "waiting", el RPC
 * ya devolvió el stock y borró las fuentes — no pide ✓.
 *
 * `admin_confirmed_missing` NO oculta el ✓ si hay fuentes: el admin puede cargar
 * a mano un producto (flag true + inyección de stock) y la clienta lo quita; ese
 * stock sigue apartado y tiene que ir a Cancelados (A56782 / A56807).
 */
export function cancelledItemNeedsStockConfirmation(item: AdminOrderItem): boolean {
  if (!isCancelledOrderItem(item)) return false;
  // 344: la transición missing -> cancelled es la señal inequívoca de que no
  // existe una pieza física para devolver. Una fuente concurrente o heredada
  // no debe volver a mandar ese pedido a Cancelados.
  if (normalizeOrderItemStatus(item.cancelled_from_status) === "missing") return false;
  const sources = item.order_item_stock_sources ?? [];
  return sources.some((s) => Number(s?.qty ?? 0) > 0);
}

export function getCancelledItemsPendingStockReturn(order: AdminOrder): AdminOrderItem[] {
  return getCancelledOrderItems(order).filter(cancelledItemNeedsStockConfirmation);
}

export function orderHasCancelledItemsPendingStockReturn(order: AdminOrder): boolean {
  return getCancelledItemsPendingStockReturn(order).length > 0;
}

export function countPickedOrderItems(items: AdminOrderItem[]): number {
  return items.filter(isPickedOrderItem).length;
}

/** Ítem sin stock, visible como "Sin stock" en el dashboard de la clienta. */
export function isMissingOrderItem(item: AdminOrderItem): boolean {
  return (
    normalizeOrderItemStatus(item.status) === "missing" && Number(item.quantity ?? 0) > 0
  );
}

/** El pedido tiene al menos un producto sin stock que la clienta ve en su dashboard. */
export function orderHasMissingItem(order: AdminOrder): boolean {
  return (order.order_items || []).some(isMissingOrderItem);
}

export function countRegularProductUnits(
  items: Array<{
    quantity?: number | null;
    variant_id?: string | null;
    color?: string | null;
    size?: string | null;
    price_snapshot?: number | null;
    is_special_extra?: boolean | null;
  }>
): number {
  return items.reduce((sum, item) => {
    // Descuentos (monto negativo) no son "unidades de producto".
    // Extras especiales positivos (PERFUME, COLLAR, etc.) sí cuentan — A56950.
    if (isSpecialExtraItem(item) && Number(item.price_snapshot ?? 0) < 0) return sum;
    return sum + (Number(item.quantity) || 0);
  }, 0);
}

export function partitionOrderItemsForDisplay(items: AdminOrderItem[]): {
  products: AdminOrderItem[];
  specialExtras: AdminOrderItem[];
} {
  const products: AdminOrderItem[] = [];
  const specialExtras: AdminOrderItem[] = [];
  for (const item of items) {
    if (isSpecialExtraItem(item)) specialExtras.push(item);
    else products.push(item);
  }
  return { products, specialExtras };
}

export interface OrderNoteExtraRow {
  key: string;
  label: string;
  badge: string;
  amount: number;
}

export function computeItemsLineSubtotal(
  items: Array<{ price_snapshot?: number | null; quantity?: number | null }>
): number {
  return items.reduce((sum, item) => {
    const price = Number(item.price_snapshot) || 0;
    const qty = Number(item.quantity) || 0;
    return sum + price * qty;
  }, 0);
}

export function buildOrderNoteExtraRows(
  notesExtras: OrderNotesExtras,
  itemsSubtotal: number
): OrderNoteExtraRow[] {
  const rows: OrderNoteExtraRow[] = [];
  if (notesExtras.shipping > 0) {
    rows.push({ key: "shipping", label: "Envío", badge: "Envío", amount: notesExtras.shipping });
  }
  if (notesExtras.discount > 0) {
    rows.push({
      key: "discount",
      label: "Descuento",
      badge: "Descuento",
      amount: -notesExtras.discount,
    });
  }
  const extrasName = resolveExtrasDisplayName(notesExtras);
  if (notesExtras.extras_amount > 0) {
    rows.push({
      key: "extras_amount",
      label: extrasName,
      badge: extrasName,
      amount: notesExtras.extras_amount,
    });
  }
  if (notesExtras.extras_percentage > 0) {
    rows.push({
      key: "extras_percentage",
      label: `${extrasName} (${notesExtras.extras_percentage}%)`,
      badge: `${extrasName} %`,
      amount: (itemsSubtotal * notesExtras.extras_percentage) / 100,
    });
  }
  return rows;
}

/** Envío / descuento / extra de notes para el dashboard de la clienta: filas + neto a sumar al total. */
export function buildCustomerOrderNoteExtras(
  rawNotes: string | null | undefined,
  billableSubtotal: number
): { rows: OrderNoteExtraRow[]; net: number } {
  const rows = buildOrderNoteExtraRows(parseOrderNotesExtrasValues(rawNotes), billableSubtotal);
  return { rows, net: rows.reduce((sum, row) => sum + row.amount, 0) };
}

export const NOTE_EXTRA_ITEM_ID_PREFIX = "note-extra:";

export function isNoteExtraDisplayItem(
  item: { id?: string | null } | null | undefined
): boolean {
  return String(item?.id || "").startsWith(NOTE_EXTRA_ITEM_ID_PREFIX);
}

export function getOrderExtraDisplayKind(item: {
  price_snapshot?: number | null;
}): "discount" | "extra" {
  return Number(item.price_snapshot) < 0 ? "discount" : "extra";
}

export function getOrderExtraDisplayName(item: {
  product_name?: string | null;
  price_snapshot?: number | null;
}): string {
  const named = String(item.product_name || "").trim();
  if (named) return named;
  return getOrderExtraDisplayKind(item) === "discount" ? "Descuento" : "Extra";
}

export function buildOrderNoteExtraDisplayItems(
  order: Pick<AdminOrder, "id" | "notes" | "order_items">
): AdminOrderItem[] {
  const notesExtras = parseOrderNotesExtrasValues(order.notes);
  const subtotal = computeItemsLineSubtotal(order.order_items || []);
  return buildOrderNoteExtraRows(notesExtras, subtotal).map((row) => ({
    id: `${NOTE_EXTRA_ITEM_ID_PREFIX}${order.id}:${row.key}`,
    order_id: order.id,
    variant_id: null,
    product_name: row.label,
    color: null,
    size: null,
    quantity: 1,
    price_snapshot: row.amount,
    status: "picked",
    is_special_extra: true,
  }));
}

/** Ítems extra visibles en la card: especiales reales + envío/descuento/extra de notes. */
export function appendExtrasToOrderCardItems(
  visibleItems: AdminOrderItem[],
  order: AdminOrder
): AdminOrderItem[] {
  const all = order.order_items || [];
  const ids = new Set(visibleItems.map((item) => item.id));
  const specials = all.filter(
    (item) =>
      isSpecialExtraItem(item) &&
      !isCancelledOrderItem(item) &&
      !ids.has(item.id)
  );
  const notes = buildOrderNoteExtraDisplayItems(order);
  if (!specials.length && !notes.length) return visibleItems;
  return [...visibleItems, ...specials, ...notes];
}

export type OrderEditSummaryChipTone =
  | "shipping"
  | "discount"
  | "extra"
  | "special"
  | "pending";

export interface OrderEditSummaryChip {
  label: string;
  tone: OrderEditSummaryChipTone;
}

export function buildOrderEditSummaryChips(
  notesExtras: OrderNotesExtras,
  specialExtraNames: string[],
  hasPendingDraft: boolean
): OrderEditSummaryChip[] {
  const chips: OrderEditSummaryChip[] = [];
  const extrasName = resolveExtrasDisplayName(notesExtras);
  if (notesExtras.shipping > 0) chips.push({ label: "Envío", tone: "shipping" });
  if (notesExtras.discount > 0) chips.push({ label: "Descuento", tone: "discount" });
  if (notesExtras.extras_amount > 0) {
    chips.push({
      label: extrasName.length > 20 ? `${extrasName.slice(0, 18)}…` : extrasName,
      tone: "extra",
    });
  }
  if (notesExtras.extras_percentage > 0) {
    const pctLabel = `${extrasName} ${notesExtras.extras_percentage}%`;
    chips.push({
      label: pctLabel.length > 20 ? `${pctLabel.slice(0, 18)}…` : pctLabel,
      tone: "extra",
    });
  }
  for (const name of specialExtraNames) {
    const trimmed = String(name || "").trim() || "Extra esp.";
    chips.push({
      label: trimmed.length > 20 ? `${trimmed.slice(0, 18)}…` : trimmed,
      tone: "special",
    });
  }
  if (hasPendingDraft) chips.push({ label: "Sin guardar", tone: "pending" });
  return chips;
}

export function formatSignedPriceAr(amount: number): string {
  const n = Number(amount) || 0;
  if (n < 0) return `− ${formatPriceAr(Math.abs(n))}`;
  return formatPriceAr(n);
}

/** Línea de devolución en edición/cierre retiro: precio negativo + variante. */
export function isReturnOrderItem(item: {
  variant_id?: string | null;
  price_snapshot?: number | null;
  is_special_extra?: boolean | null;
}): boolean {
  if (item.is_special_extra) return false;
  if (!item.variant_id) return false;
  return Number(item.price_snapshot) < 0;
}

/** Líneas que entran en total_amount (mismo criterio que rpc_admin_add_order_items_atomic). */
export function filterOrderTotalItems<T extends { status?: string | null }>(items: T[]): T[] {
  return items.filter((item) => {
    const status = normalizeOrderItemStatus(item.status);
    return status !== "cancelled" && status !== "expired";
  });
}

export function computeOrderTotalFromItems(
  items: Array<{ price_snapshot?: number | null; quantity?: number | null }>,
  notesExtras: OrderNotesExtras
): number {
  const subtotal = items.reduce((sum, item) => {
    const price = Number(item.price_snapshot) || 0;
    const qty = Number(item.quantity) || 0;
    return sum + price * qty;
  }, 0);
  const fromPercentage =
    notesExtras.extras_percentage > 0
      ? (subtotal * notesExtras.extras_percentage) / 100
      : 0;
  return floorOrderTotalAr(
    subtotal +
      notesExtras.shipping -
      notesExtras.discount +
      notesExtras.extras_amount +
      fromPercentage
  );
}

export function parseMoneyInput(value: string): number {
  const normalized = String(value || "")
    .trim()
    .replace(/\./g, "")
    .replace(",", ".");
  const n = Number(normalized);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

/** Reparto depósito general vs venta (misma lógica que admin/orders-domain.js). */
export function computeWarehouseQtySplitForOrderItem(
  quantity: number,
  stockGeneral: number,
  stockVenta: number
): { qty_from_general: number; qty_from_venta: number } {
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

/** sessionStorage/localStorage: Mi pedido ya no muestra retiro completado tras dismiss. */
export function localPickupFulfilledDismissKey(orderId: string): string {
  return `fyl-order-pickup-fulfilled-dismissed-${orderId}`;
}

export function isCustomerLocalPickupOrder(
  order: Pick<AdminOrder, "local_deferred_pickup"> | null | undefined,
  transportName?: string | null
): boolean {
  if (order?.local_deferred_pickup) return true;
  return isLocalPickupTransport(transportName);
}

/**
 * Retiro en local sin flujo diferido (zona asignada o elección manual en perfil).
 * No usa plazo 36 h ni avisos de vencimiento en Mi pedido — solo retiro especial
 * (`local_deferred_pickup`) en localidades marcadas.
 */
export function isCommonLocalPickupOrder(
  order: Pick<AdminOrder, "local_deferred_pickup"> | null | undefined,
  transportName?: string | null
): boolean {
  if (!order || order.local_deferred_pickup) return false;
  return isLocalPickupTransport(transportName);
}

/**
 * Retiro común: la clienta cerró el pedido (todo apartado) y admin debe cobrar
 * en Retiro → Apartados (morado), no en Cerrados. Incluye legacy `closed`+Pendiente.
 */
export function isCommonLocalPickupAwaitingAdminSale(
  order:
    | Pick<
        AdminOrder,
        | "status"
        | "payment_method"
        | "local_deferred_pickup"
        | "notes"
        | "transportName"
        | "order_items"
      >
    | null
    | undefined,
  transportName?: string | null
): boolean {
  const tName = transportName ?? order?.transportName ?? null;
  if (!isCommonLocalPickupOrder(order, tName)) return false;
  if (isLocalPickupOrderFulfilled(order, tName)) return false;

  // Si el pedido viene reenviado desde `admin/closed-orders.html`, forzamos
  // el tono naranja (from_closed) y evitamos que caiga en el caso "cliente cerró".
  const notes = parseOrderNotesObject(order?.notes);
  if (notes.retiro_origin === "moved_from_closed") return false;

  const pay = String(order?.payment_method || "").trim().toLowerCase();
  if (pay && pay !== "pendiente") return false;

  const status = String(order?.status || "").trim().toLowerCase();
  const items = (order?.order_items || []).filter(
    (i) => String(i.status || "").trim().toLowerCase() !== "cancelled"
  );
  if (items.length === 0) return false;

  if (items.some((i) => String(i.status || "").trim().toLowerCase() === "waiting")) {
    return false;
  }
  if (
    items.some((i) =>
      ["reserved", "awaiting_apartado"].includes(
        String(i.status || "").trim().toLowerCase()
      )
    )
  ) {
    return false;
  }

  const allResolved = items.every((i) => {
    const st = String(i.status || "").trim().toLowerCase();
    return st === "picked" || st === "missing";
  });
  if (!allResolved) return false;

  if (status === "active") return wantsCustomerClose(order);
  if (status === "closed") return true;
  return false;
}

/**
 * Retiro local cobrado en admin (Cerrar pedido → Imprimir): el pedido queda
 * `closed` con payment_method real (Efectivo/Tarjeta), no "Pendiente" del cierre
 * de la clienta. Eso distingue "en preparación" de "ya retiraste".
 *
 * Si ya tiene `local_pickup_fulfilled_at` en notes, se considera cumplido aunque
 * el cliente después cambie provincia/transporte en el perfil: el pedido cerrado
 * no debe volver a "en preparación".
 */
export function isLocalPickupOrderFulfilled(
  order: Pick<AdminOrder, "status" | "payment_method" | "local_deferred_pickup" | "notes"> | null | undefined,
  transportName?: string | null
): boolean {
  if (!order) return false;
  if (String(order.status || "").trim().toLowerCase() !== "closed") return false;

  const notes = parseOrderNotesObject(order.notes);
  if (notes.local_pickup_fulfilled_at) return true;

  if (!isCustomerLocalPickupOrder(order, transportName)) return false;

  // Solo cobro real en local (Cerrar → Imprimir). Contra Reembolso / transferencia
  // es cierre de envío o PAU: el pedido sigue en Cerrados, no se oculta del Kanban.
  const pay = String(order.payment_method || "").trim().toLowerCase();
  return pay === "efectivo" || pay === "tarjeta";
}
