"use client";

import { create } from "zustand";
import {
  filterOrdersForColumn,
  getOrderKanbanColumn,
  isFinalOrderStatus,
  shouldAutoCloseAfterCustomerRequest,
} from "@/lib/orders/classification";
import {
  filterOrdersByBoardScope,
  orderBelongsOnKanban,
  otherBoardScope,
  otherBoardTitle,
  realtimeChannelForScope,
  waitingLocalLabel,
  type BoardScope,
} from "@/lib/orders/board-scope";
import {
  ADMIN_ENABLE_24H_USES_KEY,
  applyOrderNotesPatch,
  getCancelledItemsPendingStockReturn,
  getCustomerFromOrder,
  getEnable24hUsesFromOrder,
  isNetworkStockPendingReason,
  normalizeOrderItemStatus,
  parseOrderNotesObject,
  parseStockPendingReasonConflict,
} from "@/lib/orders/domain";
import { retryNetworkStockPendingOrder } from "@/lib/supabase/order-edit";
import { useExpiryWarnSentStore } from "@/lib/orders/expiry-warning-sent";
import { normalizeSize } from "@/lib/utils/size-normalizer";
import {
  fetchOrderById,
  fetchOrdersInitial,
  fetchVariantSizeStockQty,
  isOwnManufactureVariant,
  fetchFirstOrderCustomerIds,
  emitCustomerOrderNotification,
  loadWarehouses,
  resolveStockPendingOrderRpc,
  rpcCancelOrderFull,
  rpcDismantleOrder,
  rpcCancelOrderItem,
  rpcCloseOrder,
  rpcDeleteEmptyOrder,
  rpcMarkExpiredOrderSent,
  rpcMarkItemMissing,
  rpcMarkOrderItemWaitingSource,
  rpcMarkOrderItemsPicked,
  rpcRemoveCancelledItemWriteoff,
  rpcRemoveOrderItemRestoreStock,
  rpcRevertOrderToPicked,
  rpcSendOrderToLocal,
  rpcSetKanbanInboxOwner,
  rpcSplitOrderItemStatus,
  rpcZeroVariantSizeStock,
  updateOrderKanbanScope,
} from "@/lib/supabase/order-queries";
import { rpcAdminMarkWhatsappInvalid } from "@/lib/supabase/whatsapp-invalid";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isLocalZoneCustomerShippingOrder } from "@/lib/transport/shipping-helpers";
import { formatItemProductLabel } from "@/lib/orders/customer-status-message";
import {
  recordLocalWaitItemResolution,
  syncOrderSnapshotPriorFromOrder,
} from "@/lib/orders/local-wait-notifications";
import { getWaitingSourceKind } from "@/lib/orders/waiting-source";
import {
  loadKanbanInboxView,
  persistKanbanInboxView,
  type KanbanInboxOwner,
  type KanbanInboxView,
} from "@/lib/orders/kanban-inbox";
import type { DismantleReasonId } from "@/lib/orders/dismantle-reasons";
import type { AdminOrder, AdminOrderItem, KanbanColumnId, WarehouseIds } from "@/types/orders";
import type { RealtimeChannel, RealtimePostgresInsertPayload } from "@supabase/supabase-js";

export type ToastKind = "success" | "error" | "info";

export interface OrdersToastState {
  message: string;
  kind: ToastKind;
}

interface OrdersState {
  orders: AdminOrder[];
  warehouseIds: WarehouseIds;
  boardScope: BoardScope;
  hydrated: boolean;
  toast: OrdersToastState | null;
  loadingAction: string | null;
  /** Vista Ani/Fati/General — solo Pedidos; Retiro ignora el filtro. */
  inboxView: KanbanInboxView;
  /** Customer ids con exactamente 1 pedido (estrella primera vez). */
  firstOrderCustomerIds: string[];

  hydrate: (orders: AdminOrder[], scope?: BoardScope) => void;
  refreshAll: (scopeOverride?: BoardScope) => Promise<void>;
  showToast: (message: string, kind?: ToastKind) => void;
  clearToast: () => void;
  getColumnOrders: (columnId: KanbanColumnId) => AdminOrder[];
  patchOrder: (order: AdminOrder) => void;
  removeOrder: (orderId: string) => void;
  addOrderIfMissing: (order: AdminOrder) => void;
  setInboxView: (view: KanbanInboxView) => void;
  refreshFirstOrderStars: () => Promise<void>;
  setKanbanInboxOwner: (
    customerId: string,
    owner: KanbanInboxOwner
  ) => Promise<boolean>;
  /** Marca el teléfono de la clienta como inválido en WhatsApp (migración 382). */
  markWhatsappInvalid: (customerId: string) => Promise<boolean>;

  pickAllReserved: (orderId: string) => Promise<void>;
  cancelItem: (
    orderId: string,
    itemId: string,
    options?: { restoreStock?: boolean }
  ) => Promise<void>;
  confirmCancelledItem: (orderId: string, itemId: string) => Promise<void>;
  /** Igual que confirmCancelledItem pero sin devolver stock (producto sin
   *  stock real). Ver rpc_admin_remove_cancelled_item_writeoff. */
  confirmCancelledItemNoStock: (orderId: string, itemId: string) => Promise<void>;
  confirmAllCancelledItems: (orderId: string) => Promise<void>;
  markItemMissing: (orderId: string, itemId: string) => Promise<void>;
  /** Existencias que figuran hoy en la web para variante+talle (para el aviso al presionar ✕). */
  /** Existencias que se puede ofrecer llevar a 0. En FYL (fabricación propia) siempre 0. */
  getVariantSizeStockQty: (variantId: string, size: string) => Promise<number>;
  /** Lleva a 0 el stock de variante+talle: admin confirmó que no hay existencia real. */
  zeroVariantSizeStock: (
    variantId: string,
    size: string,
    itemId?: string | null
  ) => Promise<void>;
  markItemPicked: (orderId: string, itemId: string) => Promise<void>;
  markItemWaiting: (
    orderId: string,
    itemId: string,
    source: "fabrica" | "local"
  ) => Promise<void>;
  /** Reparte un ítem con varias unidades entre apartado/espera/sin stock (flujo "¿Cuántas hay disponibles?"). */
  splitReservedItem: (
    orderId: string,
    itemId: string,
    nPicked: number,
    nWaiting: number,
    nMissing: number,
    waitingSource?: "fabrica" | "local"
  ) => Promise<void>;
  /**
   * Igual que splitReservedItem, pero permite que la espera se reparta entre
   * fábrica Y local en la misma acción (reparto por unidad). rpc_split_order_item_status
   * solo genera un ítem "waiting" por llamada, así que esto encadena dos llamadas:
   * primero separa el grupo "local" (dejando apartado real + fábrica agrupados como
   * "picked" intermedio), y después vuelve a repartir ese intermedio en apartado real
   * + espera fábrica. Un solo refresh al final.
   */
  splitReservedItemMixed: (
    orderId: string,
    itemId: string,
    nPicked: number,
    nFabrica: number,
    nLocal: number,
    nMissing: number
  ) => Promise<void>;
  closeOrder: (orderId: string, paymentMethod?: string | null) => Promise<void>;
  sendToLocal: (orderId: string) => Promise<void>;
  /** Apartados: mueve el pedido al otro tablero (Pedidos ↔ Retiro). */
  moveOrderToOtherBoard: (orderId: string) => Promise<void>;
  /** Cerrados -> Apartados: solo admin (rpc_revert_order_to_picked) */
  revertOrderToPicked: (orderId: string) => Promise<void>;
  resolveStockPending: (orderId: string) => Promise<void>;
  cancelStockPendingOrder: (orderId: string) => Promise<void>;
  dismantleOrder: (
    orderId: string,
    reason: DismantleReasonId,
    detail?: string
  ) => Promise<void>;
  /**
   * Retiro → Activos: elimina el pedido. Primero cancela `awaiting_apartado`
   * (sin stock descontado); el resto vía `rpc_cancel_order_full` (restaura
   * reserved/waiting/picked si corresponde).
   */
  deleteRetiroActiveOrder: (orderId: string) => Promise<void>;
  extendOrder24h: (orderId: string) => Promise<void>;
  /** Pedido ya vencido por el cron (status='expired'): lo reabre en Apartados
   *  sin tocar stock (ver rpc_admin_reopen_expired_order, auditoría 2026-09-15). */
  reopenExpiredOrder: (orderId: string) => Promise<void>;
  /** Corrige un pedido 'expired' que ya se resolvió fuera del sistema (marca
   *  status='sent'). No toca stock. Ver rpc_admin_mark_expired_order_sent. */
  markExpiredOrderSent: (orderId: string) => Promise<void>;

  subscribeNewOrders: () => () => void;
}

function customerIdsFromOrders(orders: AdminOrder[]): string[] {
  const ids: string[] = [];
  for (const order of orders) {
    const c = getCustomerFromOrder(order);
    if (c?.id) ids.push(c.id);
    else if (order.customer_id) ids.push(order.customer_id);
  }
  return ids;
}

async function loadFirstOrderStars(orders: AdminOrder[]): Promise<string[]> {
  try {
    const supabase = getSupabaseBrowserClient();
    const set = await fetchFirstOrderCustomerIds(supabase, customerIdsFromOrders(orders));
    return [...set];
  } catch {
    return [];
  }
}

function cloneOrders(orders: AdminOrder[]): AdminOrder[] {
  return orders.map((o) => ({
    ...o,
    order_items: (o.order_items || []).map((i) => ({ ...i })),
  }));
}

function findOrder(state: OrdersState, orderId: string): AdminOrder | undefined {
  return state.orders.find((o) => o.id === orderId);
}

/** Ítem en espera cuya resolución alimenta snapshot → campana (local/depósito o fábrica en local diferido). */
function itemWaitingForSnapshotResolution(
  item: AdminOrderItem | undefined,
  order: AdminOrder | undefined,
  wh: WarehouseIds
): boolean {
  if (!item || !order) return false;
  if (String(item.status || "").trim().toLowerCase() !== "waiting") return false;
  const kind = getWaitingSourceKind(item, wh);
  if (kind === "local") return true;
  return kind === "fabrica" && Boolean(order.local_deferred_pickup);
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return "Ocurrió un error inesperado";
}

let realtimeChannel: RealtimeChannel | null = null;

/** Checkout inserta order y luego items: reintentar hasta que haya ítems operativos. */
async function fetchOrderWhenReady(
  supabase: ReturnType<typeof getSupabaseBrowserClient>,
  orderId: string,
  attempts = 5
): Promise<AdminOrder | null> {
  let last: AdminOrder | null = null;
  for (let i = 0; i < attempts; i++) {
    last = await fetchOrderById(supabase, orderId);
    if (last && (last.order_items?.length ?? 0) > 0) return last;
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
  }
  return last;
}

export type MaybeAutoCloseResult = {
  order: AdminOrder | null;
  autoClosed: boolean;
  /** La clienta pedía cerrar y el pedido estaba listo, pero `rpc_close_order` falló. */
  autoCloseError?: string;
};

/**
 * Refresca el pedido después de resolver un ítem (apartar, marcar sin stock, dividir,
 * confirmar cancelado, etc.) y, si la clienta ya había pedido cerrar (`customer_requested_close`)
 * y el pedido quedó totalmente apartado, lo cierra automáticamente en vez de dejarlo
 * esperando en Apartados. Centralizado acá para que TODAS las acciones que puedan dejar
 * un pedido "listo" lo chequeen igual, no solo "Apartar todos" (ver `shouldAutoCloseAfterCustomerRequest`).
 *
 * Si el intento de auto-cierre falla (ej. `rpc_close_order` rechaza porque ya pasó
 * el límite de cierre, carrera con el cron de mantenimiento), la acción que sí tuvo éxito
 * (apartar/dividir/confirmar) NO se revierte: se devuelve `autoCloseError` para que el
 * caller avise al admin (antes el catch vacío dejaba el stuck silencioso tipo A56955).
 *
 * Exportada porque flujos fuera del store (Editar/Crear pedido) también pueden dejar
 * el pedido "todo apartado" con el flag pendiente.
 */
export async function refreshAndMaybeAutoClose(
  supabase: ReturnType<typeof getSupabaseBrowserClient>,
  orderId: string
): Promise<MaybeAutoCloseResult> {
  const refreshed = await fetchOrderById(supabase, orderId);
  if (!refreshed) return { order: null, autoClosed: false };
  if (!shouldAutoCloseAfterCustomerRequest(refreshed)) {
    return { order: refreshed, autoClosed: false };
  }
  try {
    // Pago lo resuelve rpc_close_order por transporte (351): COD→Contra Reembolso.
    await rpcCloseOrder(supabase, orderId);
  } catch (err) {
    return {
      order: refreshed,
      autoClosed: false,
      autoCloseError: getErrorMessage(err),
    };
  }
  const customer = getCustomerFromOrder(refreshed);
  if (
    isLocalZoneCustomerShippingOrder(
      customer?.province,
      customer?.city,
      refreshed.transportName ?? null
    )
  ) {
    await supabase
      .from("orders")
      .update({
        notes: applyOrderNotesPatch(refreshed.notes, {
          local_zone_shipping_close: true,
        }),
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId);
  }
  const closed = await fetchOrderById(supabase, orderId);
  return { order: closed ?? refreshed, autoClosed: true };
}

/** Toast unificado tras una acción admin + posible auto-cierre. */
function notifyAfterMaybeAutoClose(
  showToast: (message: string, kind?: ToastKind) => void,
  result: MaybeAutoCloseResult,
  successWhenOpen: string
) {
  if (result.autoClosed) {
    showToast("Pedido cerrado — el cliente ya había pedido el cierre", "success");
    return;
  }
  if (result.autoCloseError) {
    showToast(successWhenOpen, "success");
    showToast(
      `El cliente ya había pedido cerrar, pero no se pudo cerrar solo: ${result.autoCloseError}. Cerralo a mano.`,
      "error"
    );
    return;
  }
  showToast(successWhenOpen, "success");
}

export const useOrdersStore = create<OrdersState>((set, get) => ({
  orders: [],
  warehouseIds: { general: null, ventaPublico: null },
  boardScope: "shipping",
  hydrated: false,
  toast: null,
  loadingAction: null,
  inboxView: "general",
  firstOrderCustomerIds: [],

  hydrate: (orders, scope) => {
    set((state) => {
      const boardScope = scope ?? state.boardScope;
      const scopeChanged = boardScope !== state.boardScope;
      if (state.hydrated && !scopeChanged) {
        return { boardScope };
      }
      const wh = state.warehouseIds;
      const hasWarehouses = Boolean(wh.general || wh.ventaPublico);
      return {
        orders: hasWarehouses
          ? filterOrdersByBoardScope(orders, boardScope, { warehouseIds: wh })
          : orders,
        boardScope,
        hydrated: true,
        inboxView: boardScope === "shipping" ? loadKanbanInboxView() : "general",
      };
    });
    if ((scope ?? get().boardScope) === "shipping") {
      void get().refreshFirstOrderStars();
    }
  },

  refreshAll: async (scopeOverride) => {
    const supabase = getSupabaseBrowserClient();
    const scope = scopeOverride ?? get().boardScope;
    const [orders, warehouseIds] = await Promise.all([
      fetchOrdersInitial(supabase, scope),
      loadWarehouses(supabase),
    ]);
    set({ orders, warehouseIds, hydrated: true, boardScope: scope });
    if (scope === "shipping") {
      void get().refreshFirstOrderStars();
    }
  },

  setInboxView: (view) => {
    persistKanbanInboxView(view);
    set({ inboxView: view });
  },

  refreshFirstOrderStars: async () => {
    if (get().boardScope !== "shipping") {
      set({ firstOrderCustomerIds: [] });
      return;
    }
    const ids = await loadFirstOrderStars(get().orders);
    set({ firstOrderCustomerIds: ids });
  },

  setKanbanInboxOwner: async (customerId, owner) => {
    const supabase = getSupabaseBrowserClient();
    const previousByOrderId = new Map<
      string,
      { owner: string | null | undefined; assignedAt: string | null | undefined }
    >();
    for (const order of get().orders) {
      if (order.customer_id !== customerId) continue;
      const c = getCustomerFromOrder(order);
      previousByOrderId.set(order.id, {
        owner: c?.kanban_inbox_owner,
        assignedAt: c?.kanban_inbox_assigned_at,
      });
    }

    const assignedAt = new Date().toISOString();
    const patchOwnerOnOrders = (
      nextOwner: KanbanInboxOwner | string | null | undefined,
      nextAssignedAt: string | null | undefined
    ) => {
      set((state) => ({
        orders: state.orders.map((order) => {
          if (order.customer_id !== customerId) return order;
          const raw = order.customers;
          if (!raw) {
            return {
              ...order,
              customers: {
                id: customerId,
                full_name: null,
                phone: null,
                email: null,
                dni: null,
                city: null,
                province: null,
                kanban_inbox_owner: nextOwner ?? null,
                kanban_inbox_assigned_at: nextAssignedAt ?? null,
              },
            };
          }
          if (Array.isArray(raw)) {
            return {
              ...order,
              customers: raw.map((c) =>
                c.id === customerId || !c.id
                  ? {
                      ...c,
                      kanban_inbox_owner: nextOwner ?? null,
                      kanban_inbox_assigned_at: nextAssignedAt ?? null,
                    }
                  : c
              ),
            };
          }
          return {
            ...order,
            customers: {
              ...raw,
              kanban_inbox_owner: nextOwner ?? null,
              kanban_inbox_assigned_at: nextAssignedAt ?? null,
            },
          };
        }),
      }));
    };

    // Optimistic: el chip cambia al toque; la RPC corre en segundo plano.
    patchOwnerOnOrders(owner, assignedAt);

    try {
      await rpcSetKanbanInboxOwner(supabase, customerId, owner);
      get().showToast(
        owner === "ani" ? "Clienta asignada a Ani" : "Clienta asignada a Fati",
        "success"
      );
      return true;
    } catch (err) {
      set((state) => ({
        orders: state.orders.map((order) => {
          if (order.customer_id !== customerId) return order;
          const prev = previousByOrderId.get(order.id);
          const raw = order.customers;
          if (!raw) return order;
          if (Array.isArray(raw)) {
            return {
              ...order,
              customers: raw.map((c) =>
                c.id === customerId || !c.id
                  ? {
                      ...c,
                      kanban_inbox_owner: prev?.owner ?? null,
                      kanban_inbox_assigned_at: prev?.assignedAt ?? null,
                    }
                  : c
              ),
            };
          }
          return {
            ...order,
            customers: {
              ...raw,
              kanban_inbox_owner: prev?.owner ?? null,
              kanban_inbox_assigned_at: prev?.assignedAt ?? null,
            },
          };
        }),
      }));
      get().showToast(getErrorMessage(err), "error");
      return false;
    }
  },

  markWhatsappInvalid: async (customerId) => {
    if (!customerId) return false;
    const actionKey = `wa-invalid:${customerId}`;
    const markedAt = new Date().toISOString();
    const previousByOrderId = new Map<string, string | null | undefined>();
    for (const order of get().orders) {
      if (order.customer_id !== customerId) continue;
      previousByOrderId.set(
        order.id,
        getCustomerFromOrder(order)?.whatsapp_invalid_at
      );
    }

    const patchFlag = (nextAt: string | null) => {
      set((state) => ({
        orders: state.orders.map((order) => {
          if (order.customer_id !== customerId) return order;
          const raw = order.customers;
          if (!raw) {
            return {
              ...order,
              customers: {
                id: customerId,
                full_name: null,
                phone: null,
                email: null,
                dni: null,
                city: null,
                province: null,
                whatsapp_invalid_at: nextAt,
              },
            };
          }
          if (Array.isArray(raw)) {
            return {
              ...order,
              customers: raw.map((c) =>
                c.id === customerId || !c.id
                  ? { ...c, whatsapp_invalid_at: nextAt }
                  : c
              ),
            };
          }
          return {
            ...order,
            customers: { ...raw, whatsapp_invalid_at: nextAt },
          };
        }),
      }));
    };

    set({ loadingAction: actionKey });
    patchFlag(markedAt);

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcAdminMarkWhatsappInvalid(supabase, customerId);
      get().showToast("Aviso de número inválido enviado a la clienta", "success");
      return true;
    } catch (err) {
      set((state) => ({
        orders: state.orders.map((order) => {
          if (order.customer_id !== customerId) return order;
          const prev = previousByOrderId.get(order.id) ?? null;
          const raw = order.customers;
          if (!raw) return order;
          if (Array.isArray(raw)) {
            return {
              ...order,
              customers: raw.map((c) =>
                c.id === customerId || !c.id
                  ? { ...c, whatsapp_invalid_at: prev }
                  : c
              ),
            };
          }
          return {
            ...order,
            customers: { ...raw, whatsapp_invalid_at: prev },
          };
        }),
      }));
      get().showToast(getErrorMessage(err), "error");
      return false;
    } finally {
      set({ loadingAction: null });
    }
  },

  showToast: (message, kind = "info") => set({ toast: { message, kind } }),

  clearToast: () => set({ toast: null }),

  getColumnOrders: (columnId) =>
    filterOrdersForColumn(get().orders, columnId, {
      boardScope: get().boardScope,
      warehouseIds: get().warehouseIds,
    }),

  patchOrder: (order) =>
    set((state) => {
      // Pedido llegó (o pasó) a un estado terminal (sent/devolución/expired) vía
      // realtime: sacarlo del store en vez de dejarlo colgado. Sin esto quedaba
      // en memoria para siempre (bloat + podía matchear mal alguna columna).
      if (isFinalOrderStatus(order)) {
        return { orders: state.orders.filter((o) => o.id !== order.id) };
      }
      if (!orderBelongsOnKanban(order, state.boardScope, state.warehouseIds)) {
        return { orders: state.orders.filter((o) => o.id !== order.id) };
      }
      return {
        orders: state.orders.some((o) => o.id === order.id)
          ? state.orders.map((o) => (o.id === order.id ? order : o))
          : [...state.orders, order],
      };
    }),

  removeOrder: (orderId) =>
    set((state) => ({
      orders: state.orders.filter((o) => o.id !== orderId),
    })),

  addOrderIfMissing: (order) =>
    set((state) => {
      if (!orderBelongsOnKanban(order, state.boardScope, state.warehouseIds)) return state;
      if (state.orders.some((o) => o.id === order.id)) return state;
      return { orders: [order, ...state.orders] };
    }),

  pickAllReserved: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    const order = findOrder(get(), orderId);
    if (!order) return;

    const reservedIds = (order.order_items || [])
      .filter((i) => {
        const st = String(i.status).trim().toLowerCase();
        return st === "reserved" || st === "awaiting_apartado";
      })
      .map((i) => i.id);

    if (reservedIds.length === 0) {
      get().showToast("No hay ítems pendientes de apartar", "info");
      return;
    }

    // Predicción optimista: cómo quedaría el pedido con estos ítems ya apartados,
    // para saber de una si el cierre automático va a aplicar (evita flash en
    // Espera/Apartados antes de que vuelva la respuesta del server).
    const predictedOrder: AdminOrder = {
      ...order,
      order_items: (order.order_items || []).map((item) =>
        reservedIds.includes(item.id) ? { ...item, status: "picked" } : item
      ),
    };
    const willAutoClose = shouldAutoCloseAfterCustomerRequest(predictedOrder);

    set((state) => ({
      orders: state.orders.map((o) =>
        o.id !== orderId
          ? o
          : willAutoClose
            ? { ...predictedOrder, status: "closed" }
            : predictedOrder
      ),
      loadingAction: orderId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcMarkOrderItemsPicked(supabase, reservedIds, "pick_all");
      const result = await refreshAndMaybeAutoClose(supabase, orderId);
      if (result.order) get().patchOrder(result.order);
      notifyAfterMaybeAutoClose(get().showToast, result, "Ítems apartados");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  cancelItem: async (orderId, itemId, options) => {
    const snapshot = cloneOrders(get().orders);
    const order = findOrder(get(), orderId);
    if (!order) return;

    const remainingItems = (order.order_items || []).filter((item) => item.id !== itemId);
    const restoreStock = options?.restoreStock !== false;

    set((state) => ({
      orders: state.orders
        .map((o) =>
          o.id !== orderId ? o : { ...o, order_items: remainingItems }
        )
        .filter((o) => o.id !== orderId || (o.order_items || []).length > 0),
      loadingAction: itemId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcRemoveOrderItemRestoreStock(supabase, itemId, { restoreStock });

      if (remainingItems.length === 0) {
        get().removeOrder(orderId);
        get().showToast(
          restoreStock ? "Ítem quitado — pedido vacío" : "Ítem quitado sin devolver stock — pedido vacío",
          "success"
        );
        return;
      }

      const result = await refreshAndMaybeAutoClose(supabase, orderId);
      if (result.order) get().patchOrder(result.order);
      else get().removeOrder(orderId);
      notifyAfterMaybeAutoClose(
        get().showToast,
        result,
        restoreStock ? "Ítem quitado del pedido" : "Ítem quitado sin devolver stock"
      );
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  confirmAllCancelledItems: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    const order = findOrder(get(), orderId);
    if (!order) return;

    const pending = getCancelledItemsPendingStockReturn(order);
    if (pending.length === 0) {
      get().showToast("No hay cancelaciones pendientes de confirmar", "info");
      return;
    }

    const pendingIds = new Set(pending.map((item) => item.id));
    const loadingKey = `confirm-all-cancelled:${orderId}`;

    set((state) => ({
      orders: state.orders.map((o) =>
        o.id !== orderId
          ? o
          : {
              ...o,
              order_items: (o.order_items || []).filter((item) => !pendingIds.has(item.id)),
            }
      ),
      loadingAction: loadingKey,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      for (const item of pending) {
        const result = await rpcRemoveOrderItemRestoreStock(supabase, item.id);
        if (result?.order_deleted) {
          get().removeOrder(orderId);
          get().showToast(
            pending.length === 1
              ? "Cancelación confirmada — pedido actualizado"
              : `${pending.length} cancelaciones confirmadas — pedido actualizado`,
            "success"
          );
          return;
        }
      }

      const result = await refreshAndMaybeAutoClose(supabase, orderId);
      if (result.order) get().patchOrder(result.order);
      else get().removeOrder(orderId);
      notifyAfterMaybeAutoClose(
        get().showToast,
        result,
        pending.length === 1
          ? "Cancelación confirmada — stock actualizado"
          : `${pending.length} cancelaciones confirmadas — stock actualizado`
      );
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  confirmCancelledItem: async (orderId, itemId) => {
    const snapshot = cloneOrders(get().orders);
    const order = findOrder(get(), orderId);
    if (!order) return;

    const target = (order.order_items || []).find((i) => i.id === itemId);
    if (!target || String(target.status || "").toLowerCase() !== "cancelled") {
      get().showToast("Este producto no está cancelado", "error");
      return;
    }

    const remainingItems = (order.order_items || []).filter((item) => item.id !== itemId);

    set((state) => ({
      orders: state.orders
        .map((o) =>
          o.id !== orderId ? o : { ...o, order_items: remainingItems }
        )
        .filter((o) => o.id !== orderId || (o.order_items || []).length > 0),
      loadingAction: itemId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      const removeResult = await rpcRemoveOrderItemRestoreStock(supabase, itemId);

      // Solo quitar el pedido si el backend lo borró (p. ej. ya no quedan ítems).
      // No usar remainingItems.length: al confirmar 1 de varios cancelados con stock
      // pendiente, el pedido debe seguir visible hasta devolver todo (319).
      if (removeResult?.order_deleted) {
        get().removeOrder(orderId);
        get().showToast("Cancelación confirmada — pedido actualizado", "success");
        return;
      }

      const result = await refreshAndMaybeAutoClose(supabase, orderId);
      if (result.order) get().patchOrder(result.order);
      else get().removeOrder(orderId);
      notifyAfterMaybeAutoClose(
        get().showToast,
        result,
        "Cancelación confirmada — stock actualizado"
      );
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  /** Como confirmCancelledItem, pero para cuando el producto en realidad no
   *  existe en stock: saca el ítem sin sumarle nada al depósito (ver
   *  rpc_admin_remove_cancelled_item_writeoff, auditoría 2026-09-15). */
  confirmCancelledItemNoStock: async (orderId, itemId) => {
    const snapshot = cloneOrders(get().orders);
    const order = findOrder(get(), orderId);
    if (!order) return;

    const target = (order.order_items || []).find((i) => i.id === itemId);
    if (!target || String(target.status || "").toLowerCase() !== "cancelled") {
      get().showToast("Este producto no está cancelado", "error");
      return;
    }

    const remainingItems = (order.order_items || []).filter((item) => item.id !== itemId);

    set((state) => ({
      orders: state.orders
        .map((o) =>
          o.id !== orderId ? o : { ...o, order_items: remainingItems }
        )
        .filter((o) => o.id !== orderId || (o.order_items || []).length > 0),
      loadingAction: itemId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      const writeoffResult = await rpcRemoveCancelledItemWriteoff(supabase, itemId);

      if (writeoffResult?.order_deleted) {
        get().removeOrder(orderId);
        get().showToast("Confirmado sin devolver stock — pedido actualizado", "success");
        return;
      }

      const result = await refreshAndMaybeAutoClose(supabase, orderId);
      if (result.order) get().patchOrder(result.order);
      else get().removeOrder(orderId);
      notifyAfterMaybeAutoClose(
        get().showToast,
        result,
        "Confirmado sin devolver stock"
      );
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  markItemMissing: async (orderId, itemId) => {
    const snapshot = cloneOrders(get().orders);
    const orderBefore = findOrder(get(), orderId);
    const itemBefore = (orderBefore?.order_items || []).find((item) => item.id === itemId);
    const wh = get().warehouseIds;
    const wasWaitingDeferred = itemWaitingForSnapshotResolution(itemBefore, orderBefore, wh);

    const order = findOrder(get(), orderId);
    if (!order) return;

    set((state) => ({
      orders: state.orders.map((o) =>
        o.id !== orderId
          ? o
          : {
              ...o,
              order_items: (o.order_items || []).map((item) =>
                item.id === itemId ? { ...item, status: "missing" } : item
              ),
            }
      ),
      loadingAction: itemId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();

      // rpc_admin_mark_item_missing (no rpcUpdateOrderItemStatus): si el ítem
      // ya tenía stock reservado de verdad, da de baja esa reserva sin
      // sumarle nada al depósito -- ver auditoría 2026-09-15 (A56971/A56917).
      await rpcMarkItemMissing(supabase, itemId);

      await emitCustomerOrderNotification(supabase, {
        customerId: order.customer_id,
        orderId,
        type: "ORDER_MISSING_ITEMS",
        message: "1 producto no está disponible. Por favor revisalo en tu pedido.",
        payload: { missingCount: 1, action_url: "/dashboard?tab=active-order" },
        dedupeTypes: ["ORDER_MISSING_ITEMS", "ORDER_ALL_RESERVED"],
      });

      const missingItem = (order.order_items || []).find((item) => item.id === itemId);
      if (wasWaitingDeferred) {
        const { notificationCreated } = await recordLocalWaitItemResolution(
          orderId,
          itemId,
          "missing",
          formatItemProductLabel(missingItem || itemBefore || {})
        );
        if (notificationCreated) {
          get().showToast("Mensaje listo en la campana", "success");
        }
      }

      const refreshed = await fetchOrderById(supabase, orderId);
      if (refreshed) {
        get().patchOrder(refreshed);
        if (!wasWaitingDeferred) {
          try {
            await syncOrderSnapshotPriorFromOrder(
              orderId,
              refreshed.order_items || [],
              get().warehouseIds,
              refreshed
            );
          } catch {
            // sin snapshot activo
          }
        }
      }
      get().showToast("Producto marcado sin stock", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  getVariantSizeStockQty: async (variantId, size) => {
    if (!variantId || !size) return 0;
    try {
      const supabase = getSupabaseBrowserClient();
      const qty = await fetchVariantSizeStockQty(supabase, variantId, size);
      if (qty > 0 && (await isOwnManufactureVariant(supabase, variantId))) return 0;
      return qty;
    } catch {
      return 0;
    }
  },

  zeroVariantSizeStock: async (variantId, size, itemId) => {
    if (!variantId || !size) return;
    try {
      const supabase = getSupabaseBrowserClient();
      const result = await rpcZeroVariantSizeStock(supabase, variantId, size, itemId ?? null);
      get().showToast(
        result?.skipped ? "FYL se fabrica a pedido: el stock no se tocó" : "Existencias llevadas a 0",
        "success"
      );
    } catch (err) {
      get().showToast(getErrorMessage(err), "error");
    }
  },

  markItemPicked: async (orderId, itemId) => {
    const snapshot = cloneOrders(get().orders);
    const orderBefore = findOrder(get(), orderId);
    const itemBefore = (orderBefore?.order_items || []).find((item) => item.id === itemId);
    const wh = get().warehouseIds;
    const wasWaitingDeferred = itemWaitingForSnapshotResolution(itemBefore, orderBefore, wh);

    set((state) => ({
      orders: state.orders.map((o) =>
        o.id !== orderId
          ? o
          : {
              ...o,
              order_items: (o.order_items || []).map((item) =>
                item.id === itemId ? { ...item, status: "picked" } : item
              ),
            }
      ),
      loadingAction: itemId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcMarkOrderItemsPicked(supabase, [itemId], "pick_one");
      if (wasWaitingDeferred) {
        const { notificationCreated } = await recordLocalWaitItemResolution(
          orderId,
          itemId,
          "picked",
          formatItemProductLabel(itemBefore || {})
        );
        if (notificationCreated) {
          get().showToast("Mensaje listo en la campana", "success");
        }
      }
      const result = await refreshAndMaybeAutoClose(supabase, orderId);
      if (result.order) {
        get().patchOrder(result.order);
        if (!wasWaitingDeferred) {
          try {
            await syncOrderSnapshotPriorFromOrder(
              orderId,
              result.order.order_items || [],
              get().warehouseIds,
              result.order
            );
          } catch {
            // sin snapshot activo
          }
        }
      }
      notifyAfterMaybeAutoClose(get().showToast, result, "Producto apartado");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  markItemWaiting: async (orderId, itemId, source) => {
    const snapshot = cloneOrders(get().orders);
    const sourceCode = source === "local" ? "venta-publico" : "general";

    set((state) => ({
      orders: state.orders.map((o) =>
        o.id !== orderId
          ? o
          : {
              ...o,
              order_items: (o.order_items || []).map((item) =>
                item.id === itemId ? { ...item, status: "waiting" } : item
              ),
            }
      ),
      loadingAction: itemId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user?.id) throw new Error("Sesión admin no disponible");

      await rpcMarkOrderItemWaitingSource(supabase, itemId, sourceCode, user.id);
      const refreshed = await fetchOrderById(supabase, orderId);
      if (refreshed) get().patchOrder(refreshed);
      get().showToast(
        source === "local"
          ? `En espera (${waitingLocalLabel(get().boardScope).toLowerCase()})`
          : "En espera (fábrica)",
        "success"
      );
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  splitReservedItem: async (orderId, itemId, nPicked, nWaiting, nMissing, waitingSource) => {
    const snapshot = cloneOrders(get().orders);
    set({ loadingAction: itemId });

    try {
      const supabase = getSupabaseBrowserClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user?.id) throw new Error("Sesión admin no disponible");

      const splitResult = await rpcSplitOrderItemStatus(
        supabase,
        itemId,
        nPicked,
        nWaiting,
        nMissing,
        user.id
      );

      const newWaitingItemId = (splitResult as { split_item_ids?: { waiting?: string | null } } | null)
        ?.split_item_ids?.waiting;
      if (nWaiting > 0 && waitingSource && newWaitingItemId) {
        const sourceCode = waitingSource === "local" ? "venta-publico" : "general";
        await rpcMarkOrderItemWaitingSource(supabase, newWaitingItemId, sourceCode, user.id);
      }

      const result = await refreshAndMaybeAutoClose(supabase, orderId);
      if (result.order) get().patchOrder(result.order);
      notifyAfterMaybeAutoClose(
        get().showToast,
        result,
        `Apartados: ${nPicked} · Espera: ${nWaiting} · Sin stock: ${nMissing}`
      );
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  splitReservedItemMixed: async (orderId, itemId, nPicked, nFabrica, nLocal, nMissing) => {
    const snapshot = cloneOrders(get().orders);
    set({ loadingAction: itemId });

    try {
      const supabase = getSupabaseBrowserClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user?.id) throw new Error("Sesión admin no disponible");

      // Paso 1: separar ya el grupo "local". El resto (apartado real + fábrica)
      // queda agrupado momentáneamente como "picked" para volver a repartirlo.
      const step1 = await rpcSplitOrderItemStatus(
        supabase,
        itemId,
        nPicked + nFabrica,
        nLocal,
        nMissing,
        user.id
      );
      const step1Ids = (step1 as {
        split_item_ids?: { picked?: string | null; waiting?: string | null };
      } | null)?.split_item_ids;

      if (nLocal > 0 && step1Ids?.waiting) {
        await rpcMarkOrderItemWaitingSource(supabase, step1Ids.waiting, "venta-publico", user.id);
      }

      // Paso 2: del intermedio "picked" (apartado real + fábrica), separar la fábrica.
      if (nFabrica > 0 && step1Ids?.picked) {
        const step2 = await rpcSplitOrderItemStatus(
          supabase,
          step1Ids.picked,
          nPicked,
          nFabrica,
          0,
          user.id
        );
        const step2WaitingId = (step2 as { split_item_ids?: { waiting?: string | null } } | null)
          ?.split_item_ids?.waiting;
        if (step2WaitingId) {
          await rpcMarkOrderItemWaitingSource(supabase, step2WaitingId, "general", user.id);
        }
      }

      const result = await refreshAndMaybeAutoClose(supabase, orderId);
      if (result.order) get().patchOrder(result.order);
      notifyAfterMaybeAutoClose(
        get().showToast,
        result,
        `Apartados: ${nPicked} · Espera fábrica: ${nFabrica} · Espera local: ${nLocal} · Sin stock: ${nMissing}`
      );
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  closeOrder: async (orderId, paymentMethod) => {
    const snapshot = cloneOrders(get().orders);
    set((state) => ({
      orders: state.orders.map((o) =>
        o.id === orderId ? { ...o, status: "closed" } : o
      ),
      loadingAction: orderId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcCloseOrder(supabase, orderId, paymentMethod);
      const refreshed = await fetchOrderById(supabase, orderId);
      if (refreshed) get().patchOrder(refreshed);
      get().showToast("Pedido cerrado", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  sendToLocal: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    set({ loadingAction: orderId });

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcSendOrderToLocal(supabase, orderId);
      get().removeOrder(orderId);
      get().showToast("Pedido enviado al local", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  moveOrderToOtherBoard: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    const order = findOrder(get(), orderId);
    if (!order) return;

    const targetScope = otherBoardScope(get().boardScope);
    const targetTitle = otherBoardTitle(get().boardScope);
    set({ loadingAction: orderId });

    try {
      const supabase = getSupabaseBrowserClient();
      await updateOrderKanbanScope(supabase, orderId, order.notes, targetScope);
      get().removeOrder(orderId);
      const movedAt = new Date().toISOString();
      const movedNotes = applyOrderNotesPatch(order.notes, {
        kanban_scope: targetScope,
        retiro_origin: targetScope === "local_pickup" ? "moved_from_orders" : null,
        moved_to_local_at: targetScope === "local_pickup" ? movedAt : null,
      });
      const destCol = getOrderKanbanColumn({ ...order, notes: movedNotes });
      const destHint =
        destCol === "picked"
          ? targetScope === "local_pickup"
            ? " → Apartados (arriba)"
            : " → Apartados"
          : destCol === "active"
            ? " → Activos"
            : destCol === "waiting"
              ? " → Espera"
              : destCol === "cancelled"
                ? " → Cancelados"
                : destCol === "expired"
                  ? " → Vencido"
                  : destCol === "closed"
                    ? " → Cerrados"
                    : "";
      get().showToast(`Pedido enviado a ${targetTitle}${destHint}`, "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  revertOrderToPicked: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    set((state) => ({
      orders: state.orders.map((o) =>
        o.id === orderId ? { ...o, status: "active" } : o
      ),
      loadingAction: orderId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcRevertOrderToPicked(supabase, orderId);
      const refreshed = await fetchOrderById(supabase, orderId);
      if (refreshed) get().patchOrder(refreshed);
      get().showToast("Pedido vuelto a Apartados", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  resolveStockPending: async (orderId) => {
    const order = findOrder(get(), orderId);
    if (!order) return;

    if (String(order.status).trim().toLowerCase() !== "stock_pending") {
      get().showToast("Este pedido ya no está en stock pendiente", "info");
      return;
    }

    const notesObj = parseOrderNotesObject(order.notes);
    const reasonRaw = String(notesObj.stock_pending_reason || "").trim();
    if (isNetworkStockPendingReason(reasonRaw)) {
      set({ loadingAction: orderId });
      try {
        const supabase = getSupabaseBrowserClient();
        await retryNetworkStockPendingOrder(supabase, order);
        const result = await refreshAndMaybeAutoClose(supabase, orderId);
        if (result.order) get().patchOrder(result.order);
        notifyAfterMaybeAutoClose(
          get().showToast,
          result,
          "Stock descontado. El pedido volvió a Activos/Apartados"
        );
      } catch (err) {
        get().showToast(getErrorMessage(err), "error");
      } finally {
        set({ loadingAction: null });
      }
      return;
    }

    const parsed = parseStockPendingReasonConflict(reasonRaw);
    if (!parsed?.variant_id) {
      get().showToast(
        "No se pudo identificar el producto en conflicto. Cancelá el pedido manualmente.",
        "error"
      );
      return;
    }

    const targetItem = (order.order_items || []).find((item) => {
      const sameVariant = String(item?.variant_id || "") === String(parsed.variant_id);
      const sameSize = normalizeSize(item?.size || "") === parsed.size;
      const itemStatus = String(item?.status || "").trim().toLowerCase();
      return sameVariant && sameSize && itemStatus !== "cancelled";
    });

    if (!targetItem?.id) {
      get().showToast("No se encontró el ítem conflictivo", "error");
      return;
    }

    const snapshot = cloneOrders(get().orders);
    set((state) => ({
      orders: state.orders.map((o) =>
        o.id !== orderId
          ? o
          : {
              ...o,
              status: "active",
              order_items: (o.order_items || []).filter((i) => i.id !== targetItem.id),
            }
      ),
      loadingAction: orderId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      const refreshed = await resolveStockPendingOrderRpc(
        supabase,
        order,
        targetItem.id
      );
      // resolveStockPendingOrderRpc ya trae el pedido; si quedó listo + flag, cerrar.
      const result = refreshed
        ? await refreshAndMaybeAutoClose(supabase, orderId)
        : { order: null, autoClosed: false as const };
      if (result.order) get().patchOrder(result.order);
      else if (refreshed) get().patchOrder(refreshed);
      notifyAfterMaybeAutoClose(get().showToast, result, "Conflicto resuelto");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  cancelStockPendingOrder: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    set((state) => ({
      orders: state.orders.filter((o) => o.id !== orderId),
      loadingAction: orderId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcCancelOrderFull(supabase, orderId);
      get().removeOrder(orderId);
      get().showToast("Pedido cancelado", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  dismantleOrder: async (orderId, reason, detail) => {
    const snapshot = cloneOrders(get().orders);
    const wasAlreadyExpired = findOrder(get(), orderId)?.status === "expired";
    set((state) => ({
      orders: state.orders.filter((o) => o.id !== orderId),
      loadingAction: orderId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcDismantleOrder(supabase, orderId, reason, detail);
      get().showToast(
        wasAlreadyExpired ? "Pedido vencido desarmado" : "Pedido desarmado — stock restaurado",
        "success"
      );
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  deleteRetiroActiveOrder: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    const order = findOrder(get(), orderId);
    if (!order) return;

    if (get().boardScope !== "local_pickup") {
      get().showToast("Eliminar pedido solo está disponible en Retiro", "error");
      return;
    }
    if (getOrderKanbanColumn(order) !== "active") {
      get().showToast("Solo se puede eliminar un pedido en Activos", "error");
      return;
    }

    set((state) => ({
      orders: state.orders.filter((o) => o.id !== orderId),
      loadingAction: orderId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      const awaiting = (order.order_items || []).filter(
        (item) => normalizeOrderItemStatus(item.status) === "awaiting_apartado"
      );

      // rpc_cancel_order_full (267) no procesa awaiting_apartado: sin stock
      // descontado, hay que cancelarlos antes (rpc_cancel_order_item no restaura).
      // El trigger 319 puede borrar el pedido si ya no queda nada operacional.
      for (const item of awaiting) {
        try {
          await rpcCancelOrderItem(supabase, item.id);
        } catch (err) {
          const still = await fetchOrderById(supabase, orderId);
          if (!still) {
            get().removeOrder(orderId);
            get().showToast("Pedido eliminado", "success");
            return;
          }
          throw err;
        }
      }

      const afterAwaiting = await fetchOrderById(supabase, orderId);
      if (!afterAwaiting) {
        get().removeOrder(orderId);
        get().showToast("Pedido eliminado", "success");
        return;
      }

      try {
        await rpcCancelOrderFull(supabase, orderId);
      } catch (err) {
        // Si solo quedaron cancelled sin stock pendiente, el empty-delete alcanza.
        try {
          await rpcDeleteEmptyOrder(supabase, orderId);
          const gone = !(await fetchOrderById(supabase, orderId));
          if (gone) {
            get().removeOrder(orderId);
            get().showToast("Pedido eliminado", "success");
            return;
          }
        } catch {
          // caer al error original
        }
        throw err;
      }

      get().removeOrder(orderId);
      get().showToast("Pedido eliminado", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  extendOrder24h: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    const order = findOrder(get(), orderId);
    if (!order) return;

    // El nuevo vencimiento (17:00 hora Argentina, próximo día hábil) se
    // calcula en el servidor vía rpc_admin_extend_order_24h — no se puede
    // calcular acá sin duplicar la lógica de fn_compute_order_deadline
    // (ver supabase/canonical/258_extension_24h_business_day.sql).
    const nextNotes = applyOrderNotesPatch(order.notes, {
      [ADMIN_ENABLE_24H_USES_KEY]: getEnable24hUsesFromOrder(order) + 1,
    });

    set((state) => ({
      orders: state.orders.map((o) =>
        o.id === orderId ? { ...o, notes: nextNotes } : o
      ),
      loadingAction: orderId,
    }));

    try {
      const supabase = getSupabaseBrowserClient();
      const { error } = await supabase.rpc("rpc_admin_extend_order_24h", {
        p_order_id: orderId,
      });

      if (error) throw error;

      try {
        await useExpiryWarnSentStore.getState().clearSent(orderId);
      } catch {
        // no bloquear la prórroga si falla el clear del aviso
      }

      const refreshed = await fetchOrderById(supabase, orderId);
      if (refreshed) get().patchOrder(refreshed);
      get().showToast("Prórroga aplicada — vuelve a Apartados (amarillo)", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  reopenExpiredOrder: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    set({ loadingAction: orderId });

    try {
      const supabase = getSupabaseBrowserClient();
      const { error } = await supabase.rpc("rpc_admin_reopen_expired_order", {
        p_order_id: orderId,
      });

      if (error) throw error;

      try {
        await useExpiryWarnSentStore.getState().clearSent(orderId);
      } catch {
        // no bloquear
      }

      const refreshed = await fetchOrderById(supabase, orderId);
      if (refreshed) get().patchOrder(refreshed);
      get().showToast("Pedido reabierto — 24hs más en Vencido", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  /** Corrige un pedido 'expired' que en realidad ya se envió/entregó fuera
   *  del sistema (ej. WhatsApp) -- ver auditoría 2026-09-15, caso Palomo
   *  Juana A56173. Solo cambia status, no toca stock. */
  markExpiredOrderSent: async (orderId) => {
    const snapshot = cloneOrders(get().orders);
    set({ loadingAction: orderId });

    try {
      const supabase = getSupabaseBrowserClient();
      await rpcMarkExpiredOrderSent(supabase, orderId);
      get().removeOrder(orderId);
      get().showToast("Pedido marcado como enviado", "success");
    } catch (err) {
      set({ orders: snapshot });
      get().showToast(getErrorMessage(err), "error");
    } finally {
      set({ loadingAction: null });
    }
  },

  subscribeNewOrders: () => {
    const supabase = getSupabaseBrowserClient();
    const scope = get().boardScope;

    if (realtimeChannel) {
      supabase.removeChannel(realtimeChannel);
      realtimeChannel = null;
    }

    const pullOrder = async (orderId: string) => {
      const full = await fetchOrderWhenReady(supabase, orderId);
      if (full) get().patchOrder(full);
    };

    realtimeChannel = supabase
      .channel(realtimeChannelForScope(scope))
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "orders" },
        async (payload: RealtimePostgresInsertPayload<{ id: string }>) => {
          const newId = (payload.new as { id?: string })?.id;
          if (!newId) return;
          await pullOrder(newId);
        }
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "order_items" },
        async (payload: RealtimePostgresInsertPayload<{ order_id?: string }>) => {
          const orderId = (payload.new as { order_id?: string })?.order_id;
          if (!orderId) return;
          await pullOrder(orderId);
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "orders" },
        async (payload: { new: { id?: string } }) => {
          const orderId = payload.new?.id;
          if (!orderId) return;
          const full = await fetchOrderById(supabase, orderId);
          if (full) get().patchOrder(full);
          else get().removeOrder(orderId);
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "order_items" },
        async (payload: { new: { order_id?: string } }) => {
          const orderId = payload.new?.order_id;
          if (!orderId) return;
          const full = await fetchOrderById(supabase, orderId);
          if (full) get().patchOrder(full);
        }
      )
      .subscribe();

    return () => {
      if (realtimeChannel) {
        supabase.removeChannel(realtimeChannel);
        realtimeChannel = null;
      }
    };
  },
}));

export function useOrders() {
  return useOrdersStore();
}
