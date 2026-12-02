import {
  isLocalPickupBoardOrder,
  otherBoardScope,
  otherBoardTitle,
  type BoardScope,
} from "@/lib/orders/board-scope";
import { getOrderKanbanColumn } from "@/lib/orders/classification";
import { applyOrderNotesPatch } from "@/lib/orders/domain";
import { KANBAN_COLUMNS, type AdminOrder } from "@/types/orders";

/**
 * Qué le mostramos al admin cuando el cliente ya tiene un pedido abierto y quiere
 * cargarle productos desde "Nuevo pedido manual" (caso A59569, 2026-12-02: pedido
 * `closed` sin productos puesto en Retiro; el aviso no decía dónde estaba ni que
 * estaba vacío).
 *
 * - open: pedido active/closing_soon → se le pueden agregar productos.
 * - closed_with_products: cerrado con productos → se puede agregar, pero queda cerrado.
 * - closed_empty: cerrado y sin ningún producto vigente (todo cancelado). Agregarle
 *   productos lo deja como un envío cerrado inservible: hay que reabrirlo primero.
 */
export type ExistingOrderKind = "open" | "closed_with_products" | "closed_empty";

export interface ExistingOrderHint {
  kind: ExistingOrderKind;
  boardTitle: "Pedidos" | "Retiro";
  columnLabel: string | null;
  /** Texto listo para mostrar: "Retiro → Cerrados". */
  location: string;
}

/** Ítems que todavía cuentan como producto del pedido (no cancelados ni vencidos, con cantidad). */
export function countLiveOrderItems(order: Pick<AdminOrder, "order_items">): number {
  return (order.order_items || []).filter((item) => {
    const status = String(item.status || "").trim().toLowerCase();
    return status !== "cancelled" && status !== "expired" && Number(item.quantity ?? 0) > 0;
  }).length;
}

export function describeExistingOrder(order: AdminOrder): ExistingOrderHint {
  const boardTitle = isLocalPickupBoardOrder(order) ? "Retiro" : "Pedidos";
  const columnId = getOrderKanbanColumn(order);
  const columnLabel = columnId
    ? (KANBAN_COLUMNS.find((c) => c.id === columnId)?.label ?? null)
    : null;
  const location = columnLabel ? `${boardTitle} → ${columnLabel}` : boardTitle;

  const isClosed = String(order.status || "").trim().toLowerCase() === "closed";
  let kind: ExistingOrderKind = "open";
  if (isClosed) {
    kind = countLiveOrderItems(order) === 0 ? "closed_empty" : "closed_with_products";
  }

  return { kind, boardTitle, columnLabel, location };
}

export interface MoveDestination {
  title: string;
  columnLabel: string | null;
  /** Texto listo para mostrar: "Retiro → Cerrados". */
  location: string;
}

/**
 * A qué tablero y columna va a parar un pedido al pasarlo al otro tablero
 * (Pedidos ↔ Retiro). Se usa en el cartel de confirmación y en el aviso posterior,
 * para que nadie tenga que adivinar dónde buscarlo (caso A59569: pasó a Retiro →
 * Apartados pero en el celular Retiro abre en Activos y "no aparecía").
 */
export function describeMoveDestination(
  order: AdminOrder,
  currentScope: BoardScope,
  movedAtIso: string = new Date().toISOString()
): MoveDestination {
  const targetScope = otherBoardScope(currentScope);
  const title = otherBoardTitle(currentScope);
  const movedNotes = applyOrderNotesPatch(order.notes, {
    kanban_scope: targetScope,
    retiro_origin: targetScope === "local_pickup" ? "moved_from_orders" : null,
    moved_to_local_at: targetScope === "local_pickup" ? movedAtIso : null,
  });
  const columnId = getOrderKanbanColumn({ ...order, notes: movedNotes });
  const columnLabel = columnId
    ? (KANBAN_COLUMNS.find((c) => c.id === columnId)?.label ?? null)
    : null;
  return { title, columnLabel, location: columnLabel ? `${title} → ${columnLabel}` : title };
}
