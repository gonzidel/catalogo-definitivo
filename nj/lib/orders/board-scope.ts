import { isCustomerSourcedOrder, parseOrderNotesObject } from "@/lib/orders/domain";
import { orderHasRetiroDepositWaiting } from "@/lib/orders/retiro-deposit-waiting";
import type { AdminOrder, WarehouseIds } from "@/types/orders";

export type BoardScope = "shipping" | "local_pickup";

/**
 * Color de origen en columna Apartados de Retiro:
 * - customer → verde (dashboard/clienta)
 * - moved → amarillo (enviado desde Pedidos)
 * - admin_local → celeste (public-sales / espejo / admin en retiro)
 */
export type RetiroActiveOriginTone = "customer" | "moved" | "from_closed" | "admin_local";

export function getRetiroActiveOriginTone(
  order: Pick<AdminOrder, "source" | "notes">
): RetiroActiveOriginTone {
  const notes = parseOrderNotesObject(order.notes);
  if (
    notes.mirrored_from_local_order === true ||
    notes.retiro_origin === "public_sales" ||
    notes.retiro_origin === "retiro" ||
    notes.retiro_origin === "admin_local"
  ) {
    return "admin_local";
  }

  const source = String(order.source || "").trim().toLowerCase();
  if (
    source === "admin" ||
    source === "pau" ||
    source.startsWith("admin/") ||
    source.startsWith("nj/admin")
  ) {
    return "admin_local";
  }

  if (notes.retiro_origin === "moved_from_closed") {
    return "from_closed";
  }

  if (notes.retiro_origin === "moved_from_orders" || notes.kanban_scope === "local_pickup") {
    return "moved";
  }

  if (isCustomerSourcedOrder(order)) return "customer";
  return "admin_local";
}

/** Retiro → Activos: común (clienta) arriba; luego Pedidos; luego Retiro/Caja. */
export function retiroActiveColumnSortKey(
  order: Pick<AdminOrder, "source" | "notes">
): number {
  const tone = getRetiroActiveOriginTone(order);
  if (tone === "customer") return 0;
  if (tone === "moved" || tone === "from_closed") return 1;
  return 2;
}

/** Pedido movido Pedidos → Retiro con el botón Local / Enviar al local. */
export function isMovedFromOrdersToRetiro(
  order: Pick<AdminOrder, "notes">
): boolean {
  return parseOrderNotesObject(order.notes).retiro_origin === "moved_from_orders";
}

/**
 * Momento del pase a Retiro: `notes.moved_to_local_at`, si no `updated_at`,
 * si no `created_at`. Sirve para dejar arriba los recién enviados desde Pedidos.
 */
export function getMovedToLocalAtMs(
  order: Pick<AdminOrder, "notes" | "updated_at" | "created_at">
): number {
  const stamped = parseOrderNotesObject(order.notes).moved_to_local_at;
  if (typeof stamped === "string" && stamped.trim()) {
    const t = new Date(stamped).getTime();
    if (!Number.isNaN(t)) return t;
  }
  if (order.updated_at) {
    const t = new Date(order.updated_at).getTime();
    if (!Number.isNaN(t)) return t;
  }
  const created = new Date(order.created_at).getTime();
  return Number.isNaN(created) ? 0 : created;
}

/**
 * Retiro → Apartados: primero los enviados desde Pedidos (más reciente arriba),
 * después los que esperan cobro en local, después el resto.
 */
export function compareRetiroPickedColumn(
  a: AdminOrder,
  b: AdminOrder,
  options?: {
    isAwaitingSale?: (order: AdminOrder) => boolean;
    tieBreak?: (a: AdminOrder, b: AdminOrder) => number;
  }
): number {
  const aMoved = isMovedFromOrdersToRetiro(a) ? 0 : 1;
  const bMoved = isMovedFromOrdersToRetiro(b) ? 0 : 1;
  if (aMoved !== bMoved) return aMoved - bMoved;
  if (aMoved === 0) {
    const byMove = getMovedToLocalAtMs(b) - getMovedToLocalAtMs(a);
    if (byMove !== 0) return byMove;
  }

  const awaiting = options?.isAwaitingSale;
  if (awaiting) {
    const aSale = awaiting(a) ? 0 : 1;
    const bSale = awaiting(b) ? 0 : 1;
    if (aSale !== bSale) return aSale - bSale;
  }

  return options?.tieBreak?.(a, b) ?? 0;
}

/** Override manual admin (notes.kanban_scope) para mover entre Pedidos ↔ Retiro. */
export function getKanbanScopeOverride(
  order: Pick<AdminOrder, "notes">
): BoardScope | null {
  const raw = parseOrderNotesObject(order.notes).kanban_scope;
  if (raw === "shipping" || raw === "local_pickup") return raw;
  return null;
}

const RETIRO_EXPLICIT_ORIGINS = new Set(["public_sales", "retiro", "admin_local"]);

/**
 * Retiro en Kanban: solo señal explícita, no el transporte del perfil
 * ni la geo (Chaco / Corrientes Capital).
 *
 * - `kanban_scope` (botón Local / Depósito / Enviar al local)
 * - espejo caja (`retiro_origin` / `mirrored_from_local_order`)
 * - `local_deferred_pickup` (checkout 309, 36 h)
 * - `local_pickup_fulfilled_at` (ya cobrado en local)
 *
 * El perfil "Retira local" sigue en Pedidos hasta Local o Enviar al local.
 */
export function isLocalPickupBoardOrder(
  order: Pick<AdminOrder, "transportName" | "local_deferred_pickup" | "customers" | "notes">
): boolean {
  const override = getKanbanScopeOverride(order);
  if (override === "shipping") return false;
  if (override === "local_pickup") return true;

  const notes = parseOrderNotesObject(order.notes);
  if (notes.mirrored_from_local_order === true) return true;
  const origin = String(notes.retiro_origin || "").trim().toLowerCase();
  if (RETIRO_EXPLICIT_ORIGINS.has(origin)) return true;
  if (order.local_deferred_pickup) return true;
  if (notes.local_pickup_fulfilled_at) return true;

  return false;
}

export function orderMatchesBoardScope(
  order: Pick<AdminOrder, "transportName" | "local_deferred_pickup" | "customers" | "notes">,
  scope: BoardScope
): boolean {
  const isPickup = isLocalPickupBoardOrder(order);
  return scope === "local_pickup" ? isPickup : !isPickup;
}

/** Destino del botón Apartados: Local ↔ Depósito (otro tablero). */
export function otherBoardScope(scope: BoardScope): BoardScope {
  return scope === "local_pickup" ? "shipping" : "local_pickup";
}

export function otherBoardButtonLabel(scope: BoardScope): string {
  return scope === "local_pickup" ? "Depósito" : "Local";
}

export function otherBoardTitle(scope: BoardScope): string {
  return scope === "local_pickup" ? "Pedidos" : "Retiro";
}

export function filterOrdersByBoardScope(
  orders: AdminOrder[],
  scope: BoardScope,
  options?: { warehouseIds?: WarehouseIds }
): AdminOrder[] {
  const wh = options?.warehouseIds;
  if (wh?.general || wh?.ventaPublico) {
    return orders.filter((order) => orderBelongsOnKanban(order, scope, wh));
  }
  return orders.filter((order) => orderMatchesBoardScope(order, scope));
}

/**
 * Pedido visible en el tablero.
 *
 * Espera cruzada **solo** Retiro → Pedidos (depósito pendiente en un pedido que
 * sí es de Retiro): el área Pedidos puede verlo en Espera.
 *
 * No se espeja Pedidos → Retiro: un SEDE/envío con «pregunta al local» (espera
 * venta-publico) debe quedarse en `/orders`. Incidente 2026-12-16 A60172.
 */
export function orderBelongsOnKanban(
  order: AdminOrder,
  scope: BoardScope,
  warehouseIds?: WarehouseIds
): boolean {
  if (orderMatchesBoardScope(order, scope)) return true;
  if (!warehouseIds) return false;
  if (
    scope === "shipping" &&
    isLocalPickupBoardOrder(order) &&
    orderHasRetiroDepositWaiting(order, warehouseIds)
  ) {
    return true;
  }
  return false;
}

/** Label UI del origen waiting `local` (venta-publico). */
export function waitingLocalLabel(scope: BoardScope): string {
  return scope === "local_pickup" ? "Depósito" : "Local";
}

export function waitingLocalShortLabel(scope: BoardScope): string {
  return scope === "local_pickup" ? "D" : "L";
}

export function realtimeChannelForScope(scope: BoardScope): string {
  return scope === "local_pickup"
    ? "orders-kanban-retiro"
    : "orders-kanban-shipping";
}

export function boardTitleForScope(scope: BoardScope): string {
  return scope === "local_pickup" ? "Retiro" : "Pedidos";
}
