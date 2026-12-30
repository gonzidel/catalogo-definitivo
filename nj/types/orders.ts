export type OrderItemStatus =
  | "reserved"
  | "awaiting_apartado"
  | "picked"
  | "waiting"
  | "missing"
  | "cancelled"
  | "expired";

export type OrderStatus =
  | "active"
  | "closing_soon"
  | "closed"
  | "sent"
  | "stock_pending"
  | "devolución"
  | "devolucion"
  | "cancelled"
  | "expired";

export type WarehouseLabel = "General" | "Local" | "Mixto" | null;

export type KanbanColumnId =
  | "active"
  | "picked"
  | "waiting"
  | "closed"
  | "stock_pending"
  | "cancelled"
  | "expired";

export interface OrderItemStockSource {
  warehouse_id: string;
  qty: number;
}

export type KanbanInboxOwner = "ani" | "fati";

export interface AdminOrderCustomer {
  id: string;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  dni: string | null;
  transport_id?: string | null;
  city: string | null;
  province: string | null;
  /** Dueña WhatsApp/inbox Pedidos (Ani/Fati). Solo shipping. */
  kanban_inbox_owner?: KanbanInboxOwner | string | null;
  kanban_inbox_assigned_at?: string | null;
  /** Admin marcó el teléfono como inválido en WhatsApp (migración 382). */
  whatsapp_invalid_at?: string | null;
}

export interface AdminOrderItem {
  id: string;
  order_id: string;
  variant_id: string | null;
  product_name: string | null;
  color: string | null;
  size: string | null;
  quantity: number;
  price_snapshot: number | null;
  imagen?: string | null;
  status: OrderItemStatus | string;
  deferred_stock_pending?: boolean | null;
  admin_confirmed_missing?: boolean | null;
  /** Estado previo persistido por migración 344 al pasar a cancelled. */
  cancelled_from_status?: OrderItemStatus | string | null;
  checked_by?: string | null;
  checked_at?: string | null;
  order_item_stock_sources?: OrderItemStockSource[];
  warehouseLabel?: WarehouseLabel;
  /** Enrichment: promo 2x1/2xMonto o oferta por color activa (ver offer-badges.ts). */
  isOffer?: boolean;
  /** Extra/descuento sin variante (caja de regalo, resta, etc.). */
  is_special_extra?: boolean | null;
}

export interface AdminTransport {
  id: string;
  name: string;
}

export interface AdminOrder {
  id: string;
  order_number: string | null;
  status: OrderStatus | string;
  customer_id: string;
  total_amount: number | null;
  payment_confirmed_at?: string | null;
  correo_shipping_cost?: number | null;
  invoice_status?: string | null;
  notes: string | null;
  payment_method?: string | null;
  source: string | null;
  created_at: string;
  /** Última escritura en `orders` (p. ej. al mover Pedidos ↔ Retiro). */
  updated_at?: string | null;
  sent_at?: string | null;
  expires_at?: string | null;
  dismantle_at?: string | null;
  /** Momento en que el cron pasó el pedido a status=expired (si aplica). */
  expired_at?: string | null;
  local_deferred_pickup?: boolean | null;
  pickup_timer_started_at?: string | null;
  transport_id?: string | null;
  customers?: AdminOrderCustomer | AdminOrderCustomer[] | null;
  order_items?: AdminOrderItem[];
  transportName?: string | null;
  transportBadgeClass?: string | null;
}

export interface WarehouseIds {
  general: string | null;
  ventaPublico: string | null;
}

export interface PaymentMethod {
  id: string;
  name: string;
}

export const KANBAN_COLUMNS: { id: KanbanColumnId; label: string }[] = [
  { id: "active", label: "Activos" },
  { id: "picked", label: "Apartados" },
  { id: "waiting", label: "Espera" },
  { id: "closed", label: "Cerrados" },
  { id: "stock_pending", label: "Stock Pend." },
  { id: "cancelled", label: "Cancelados" },
  { id: "expired", label: "Vencido" },
];
