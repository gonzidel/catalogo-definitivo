import {
  applyOrderNotesPatch,
  getTransportBadgeClass,
  parseOrderNotesObject,
} from "@/lib/orders/domain";
import {
  filterOrdersByBoardScope,
  isLocalPickupBoardOrder,
  type BoardScope,
} from "@/lib/orders/board-scope";
import { isFinalOrderStatus } from "@/lib/orders/classification";
import { tokenizeCustomerSearch } from "@/lib/orders/customer-search";
import { enrichOrderItemsWithOfferFlags } from "@/lib/orders/offer-badges";
import { enrichOrderItemsWithWarehouseLabels } from "@/lib/orders/warehouse-labels";
import type { DismantleReasonId } from "@/lib/orders/dismantle-reasons";
import type {
  AdminOrder,
  AdminTransport,
  PaymentMethod,
  WarehouseIds,
} from "@/types/orders";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Única fuente de verdad — SSR, fetchOrderById, realtime, post-RPC.
 *  Nota: `cancelled_from_status` requiere la migración 344 antes de desplegar este frontend. */
export const ORDER_SELECT = `
  id, order_number, status, customer_id, total_amount, notes, source, payment_method,
  created_at, updated_at, sent_at, expires_at, dismantle_at, expired_at, local_deferred_pickup, pickup_timer_started_at, transport_id,
  customers(id, full_name, phone, email, dni, transport_id, city, province, kanban_inbox_owner, kanban_inbox_assigned_at, whatsapp_invalid_at),
  order_items(
    id, order_id, variant_id, product_name, color, size, quantity,
    price_snapshot, imagen, status, admin_confirmed_missing, cancelled_from_status, checked_by, checked_at,
    order_item_stock_sources(warehouse_id, qty)
  )
`;

/** Fallback si 382 aún no está aplicada (sin whatsapp_invalid_at). */
const ORDER_SELECT_WITHOUT_WA_INVALID = `
  id, order_number, status, customer_id, total_amount, notes, source, payment_method,
  created_at, updated_at, sent_at, expires_at, dismantle_at, expired_at, local_deferred_pickup, pickup_timer_started_at, transport_id,
  customers(id, full_name, phone, email, dni, transport_id, city, province, kanban_inbox_owner, kanban_inbox_assigned_at),
  order_items(
    id, order_id, variant_id, product_name, color, size, quantity,
    price_snapshot, imagen, status, admin_confirmed_missing, cancelled_from_status, checked_by, checked_at,
    order_item_stock_sources(warehouse_id, qty)
  )
`;

/** Fallback si 338 aún no está aplicada (columnas inbox ausentes). */
const ORDER_SELECT_WITHOUT_INBOX = `
  id, order_number, status, customer_id, total_amount, notes, source, payment_method,
  created_at, updated_at, sent_at, expires_at, dismantle_at, expired_at, local_deferred_pickup, pickup_timer_started_at, transport_id,
  customers(id, full_name, phone, email, dni, transport_id, city, province),
  order_items(
    id, order_id, variant_id, product_name, color, size, quantity,
    price_snapshot, imagen, status, admin_confirmed_missing, cancelled_from_status, checked_by, checked_at,
    order_item_stock_sources(warehouse_id, qty)
  )
`;

function isMissingInboxColumnError(error: { message?: string; details?: string; hint?: string } | null): boolean {
  const blob = `${error?.message || ""} ${error?.details || ""} ${error?.hint || ""}`.toLowerCase();
  return blob.includes("kanban_inbox_owner") || blob.includes("kanban_inbox_assigned_at");
}

function isMissingWhatsappInvalidColumnError(error: { message?: string; details?: string; hint?: string } | null): boolean {
  const blob = `${error?.message || ""} ${error?.details || ""} ${error?.hint || ""}`.toLowerCase();
  return blob.includes("whatsapp_invalid");
}

// "expired" se sacó de este filtro (2026-09-15): antes un pedido vencido y
// desarmado por rpc_orders_daily_maintenance quedaba invisible para siempre en
// todo el admin (no podía avisarse a la clienta ni "Desarmar"/archivar desde
// la UI). Ahora sí se trae y getOrderKanbanColumn lo manda a "Cancelados".
// Solo 63 filas en total a la fecha de este cambio -- no hace falta acotar por fecha.
const OPERATIONAL_STATUS_FILTER = '("sent","devolución","devolucion")';
const OPERATIONAL_ORDERS_PAGE_SIZE = 200;
const OPERATIONAL_ORDERS_MAX_ROWS = 2000;
const FULL_ORDER_HYDRATE_CHUNK = 60;

/**
 * Claves para Pedidos vs Retiro, sin imágenes/precios.
 * Paginar el SELECT completo + ítems + fuentes reventaba la página 2
 * (timeout/payload) y el catch devolvía solo los 200 más nuevos: el botón
 * Local escribía bien pero /retiro no veía el pedido (A56595 rank 203;
 * 2026-09-11: 21 de 85 local_pickup siguen fuera de la página 1).
 */
const ORDER_BOARD_KEY_SELECT = `
  id, notes, status, source, payment_method, created_at, local_deferred_pickup, transport_id,
  customers(id, city, province, transport_id),
  order_items(id, status, order_item_stock_sources(warehouse_id, qty))
`;

function formatQueryError(error: QueryError): string {
  if (!error) return "";
  return [error.message, error.details, error.hint].filter(Boolean).join(" | ");
}

type QueryError = { message?: string; details?: string; hint?: string } | null;

async function fetchOperationalRange(
  supabase: SupabaseClient,
  select: string,
  from: number,
  pageSize: number
): Promise<{ data: unknown[] | null; error: QueryError }> {
  const to = from + pageSize - 1;
  const { data, error } = await supabase
    .from("orders")
    .select(select)
    .not("status", "in", OPERATIONAL_STATUS_FILTER)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to);
  return { data: (data as unknown[]) ?? null, error };
}

/**
 * Página todos los operativos. Si una página grande falla, reintenta en 50
 * desde el mismo offset. No trata un corte a mitad de camino como éxito.
 */
async function fetchOperationalOrderRows(
  supabase: SupabaseClient,
  select: string
): Promise<{ data: unknown[] | null; error: QueryError }> {
  const all: unknown[] = [];
  let from = 0;
  let pageSize = OPERATIONAL_ORDERS_PAGE_SIZE;
  while (from < OPERATIONAL_ORDERS_MAX_ROWS) {
    let { data, error } = await fetchOperationalRange(supabase, select, from, pageSize);
    if (error && pageSize > 50) {
      pageSize = 50;
      ({ data, error } = await fetchOperationalRange(supabase, select, from, pageSize));
    }
    if (error) {
      if (all.length > 0) {
        console.error("fetchOperationalOrderRows stopped after", all.length, error);
        return { data: all, error };
      }
      return { data: null, error };
    }
    const rows = data || [];
    all.push(...rows);
    if (rows.length < pageSize) {
      return { data: all, error: null };
    }
    from += pageSize;
  }
  return { data: all, error: null };
}

async function fetchOrdersByIds(
  supabase: SupabaseClient,
  ids: string[],
  select: string
): Promise<{ data: unknown[]; error: QueryError }> {
  const all: unknown[] = [];
  for (let i = 0; i < ids.length; i += FULL_ORDER_HYDRATE_CHUNK) {
    const chunk = ids.slice(i, i + FULL_ORDER_HYDRATE_CHUNK);
    const { data, error } = await supabase.from("orders").select(select).in("id", chunk);
    if (error) return { data: all, error };
    all.push(...((data as unknown[]) || []));
  }
  return { data: all, error: null };
}

/** Reintenta SELECT de pedidos si faltan columnas 382 o 338. */
async function fetchOrdersByIdsWithFallbacks(
  supabase: SupabaseClient,
  ids: string[]
): Promise<{ data: unknown[]; error: QueryError }> {
  let full = await fetchOrdersByIds(supabase, ids, ORDER_SELECT);
  if (full.error && isMissingWhatsappInvalidColumnError(full.error)) {
    full = await fetchOrdersByIds(supabase, ids, ORDER_SELECT_WITHOUT_WA_INVALID);
  }
  if (full.error && isMissingInboxColumnError(full.error)) {
    full = await fetchOrdersByIds(supabase, ids, ORDER_SELECT_WITHOUT_INBOX);
  }
  return full;
}

const GLOBAL_SEARCH_ORDER_LIMIT = 25;

async function fetchCustomerIdsForGlobalSearch(
  supabase: SupabaseClient,
  escapedQuery: string
): Promise<string[]> {
  const ids = new Set<string>();

  const { data, error } = await supabase
    .from("customers")
    .select("id")
    .or(
      `full_name.ilike.%${escapedQuery}%,dni.ilike.%${escapedQuery}%,phone.ilike.%${escapedQuery}%,email.ilike.%${escapedQuery}%,customer_number.ilike.%${escapedQuery}%`
    )
    .limit(20);
  if (error) {
    console.error("fetchCustomerIdsForGlobalSearch error:", formatQueryError(error) || error);
  } else {
    for (const row of (data || []) as { id: string }[]) {
      if (row?.id) ids.add(row.id);
    }
  }

  // El picker de Retiro (public_sales_customers) muestra "Apellido, Nombre".
  // Un ilike literal de "gimenez, belen" nunca matchea full_name="Belen
  // Gimenez" (orden invertido + coma). Se arma un AND por token (cada
  // palabra debe aparecer en algún lado de full_name, en cualquier orden) --
  // ver auditoría 2026-09-15, caso Gimenez, Belen / pedido A56946.
  const tokens = tokenizeCustomerSearch(escapedQuery);
  if (tokens.length > 1) {
    let tokenQuery = supabase.from("customers").select("id");
    for (const t of tokens) {
      tokenQuery = tokenQuery.ilike("full_name", `%${t}%`);
    }
    const { data: tokenData, error: tokenError } = await tokenQuery.limit(20);
    if (tokenError) {
      console.error("fetchCustomerIdsForGlobalSearch (tokens) error:", formatQueryError(tokenError) || tokenError);
    } else {
      for (const row of (tokenData || []) as { id: string }[]) {
        if (row?.id) ids.add(row.id);
      }
    }
  }

  return [...ids];
}

// "sent"/"devolución" son pedidos ya resueltos (entregados / devueltos) --
// mostrarlos en "Fuera del tablero" es ruido, no algo que el admin necesite
// gestionar. Solo interesa lo que quedó "perdido": expired (y cualquier otro
// status no operativo que aparezca a futuro). Ver feedback 2026-09-15.
const GLOBAL_SEARCH_EXCLUDED_STATUSES = new Set(["sent", "devolución", "devolucion"]);

/**
 * Búsqueda global sin filtro de status en la consulta (por nombre/DNI/Nº de
 * pedido puede coincidir con cualquier pedido), pensada para el buscador que
 * YA existe en cada columna del Kanban (KanbanColumnSearch / KanbanColumn.tsx).
 * A diferencia del pool operativo (fetchOperationalOrderRows / fetchOrdersInitial),
 * esta consulta sí puede traer pedidos en estado terminal -- pero el resultado
 * final filtra "sent"/"devolución" (ver GLOBAL_SEARCH_EXCLUDED_STATUSES): esos
 * ya están resueltos y no aportan nada al admin en este buscador.
 *
 * Ver auditoría 2026-09-15: pedidos vencidos ("expired", desarmados por
 * rpc_orders_daily_maintenance) quedaban invisibles para siempre en todo el
 * admin, incluso buscando por nombre/DNI/Nº de pedido. Se usa solo para
 * mostrar resultados de solo lectura fuera del tablero (OrderSearchResultCard);
 * no participa de fetchOrdersInitial ni de getOrderKanbanColumn.
 */
export async function searchOrdersGlobal(
  supabase: SupabaseClient,
  rawQuery: string
): Promise<AdminOrder[]> {
  const query = String(rawQuery || "").trim();
  if (query.length < 2) return [];
  const escaped = query.replace(/[%_]/g, "");

  const [customerIds, byOrderNumber] = await Promise.all([
    fetchCustomerIdsForGlobalSearch(supabase, escaped),
    supabase
      .from("orders")
      .select("id")
      .ilike("order_number", `%${escaped}%`)
      .limit(GLOBAL_SEARCH_ORDER_LIMIT),
  ]);

  const idSet = new Set<string>();
  for (const row of (byOrderNumber.data || []) as { id: string }[]) {
    if (row?.id) idSet.add(row.id);
  }

  if (customerIds.length) {
    const { data, error } = await supabase
      .from("orders")
      .select("id")
      .in("customer_id", customerIds)
      .order("created_at", { ascending: false })
      .limit(GLOBAL_SEARCH_ORDER_LIMIT);
    if (error) {
      console.error("searchOrdersGlobal by customer error:", formatQueryError(error) || error);
    } else {
      for (const row of (data || []) as { id: string }[]) {
        if (row?.id) idSet.add(row.id);
      }
    }
  }

  if (!idSet.size) return [];

  let full = await fetchOrdersByIdsWithFallbacks(supabase, [...idSet]);
  if (full.error && !full.data.length) {
    console.error("searchOrdersGlobal hydrate error:", full.error);
    return [];
  }

  return (full.data as AdminOrder[])
    .filter((order) => !GLOBAL_SEARCH_EXCLUDED_STATUSES.has(String(order.status || "").trim().toLowerCase()))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, GLOBAL_SEARCH_ORDER_LIMIT);
}

/**
 * Patrones ILIKE sobre `orders.notes` (columna `text`, no `jsonb` -- por eso no
 * se puede usar `notes->>campo` en el filtro SQL) que replican, uno a uno, las
 * señales de `isLocalPickupBoardOrder()` en board-scope.ts. Si se agrega una
 * señal nueva ahí, agregarla también aquí.
 */
const RETIRO_NOTES_ILIKE_PATTERNS = [
  '%"kanban_scope":"local_pickup"%',
  '%"retiro_origin":"%',
  '%"mirrored_from_local_order":true%',
  '%"local_pickup_fulfilled_at":"%',
];

/**
 * Pool de candidatos a Retiro consultado directo en SQL (no depende de traer
 * primero el pool paginado de operativos, a diferencia de fetchOrdersInitial
 * con scope "shipping"). Arregla el bug donde pedidos local_pickup "viejos"
 * (fuera del rango de páginas más recientes) no aparecían en /retiro.
 */
async function fetchLocalPickupCandidateIds(
  supabase: SupabaseClient
): Promise<Set<string>> {
  const ids = new Set<string>();
  const queries = [
    supabase
      .from("orders")
      .select("id")
      .eq("local_deferred_pickup", true)
      .not("status", "in", OPERATIONAL_STATUS_FILTER),
    ...RETIRO_NOTES_ILIKE_PATTERNS.map((pattern) =>
      supabase
        .from("orders")
        .select("id")
        .ilike("notes", pattern)
        .not("status", "in", OPERATIONAL_STATUS_FILTER)
    ),
  ];
  const results = await Promise.all(queries);
  for (const { data, error } of results) {
    if (error) {
      console.error("fetchLocalPickupCandidateIds error:", formatQueryError(error) || error);
      continue;
    }
    for (const row of (data || []) as { id: string }[]) {
      if (row?.id) ids.add(row.id);
    }
  }
  return ids;
}

/**
 * Lista propia de Retiro: consulta directo por señal de local_pickup en SQL
 * en lugar de heredar el pool paginado (hasta 2000 filas) que usa /orders y
 * filtrar en JS. Ver auditoría 2026-09-14 (retiro no es "solo un filtro").
 *
 * 2026-12-16: ya no se mezclan pedidos de Pedidos solo por tener ítems
 * `waiting` (espera local / pregunta al local). Eso metía SEDE/envíos en
 * `/retiro` (ej. A60172). La espera local se gestiona en `/orders`.
 */
async function fetchRetiroOrdersDirect(
  supabase: SupabaseClient,
  warehouseIds: WarehouseIds,
  transports: Map<string, AdminTransport>
): Promise<AdminOrder[]> {
  const candidateIds = await fetchLocalPickupCandidateIds(supabase);
  if (!candidateIds.size) return [];

  let full = await fetchOrdersByIdsWithFallbacks(supabase, [...candidateIds]);
  if (full.error && !full.data.length) {
    console.error("fetchRetiroOrdersDirect hydrate error:", full.error);
    return [];
  }

  const enriched = await enrichOrders(
    supabase,
    full.data as AdminOrder[],
    warehouseIds,
    transports
  );
  return filterOrdersByBoardScope(enriched, "local_pickup", { warehouseIds }).filter(
    (order) => !isFinalOrderStatus(order)
  );
}

export async function loadWarehouses(
  supabase: SupabaseClient
): Promise<WarehouseIds> {
  const { data } = await supabase.from("warehouses").select("id, code");
  const ids: WarehouseIds = { general: null, ventaPublico: null };
  for (const w of data || []) {
    if (w.code === "general") ids.general = w.id;
    if (w.code === "venta-publico") ids.ventaPublico = w.id;
  }
  return ids;
}

export async function loadTransports(
  supabase: SupabaseClient
): Promise<Map<string, AdminTransport>> {
  const { data } = await supabase.from("transports").select("id, name");
  const map = new Map<string, AdminTransport>();
  for (const t of data || []) {
    if (t.id && t.name) map.set(t.id, { id: t.id, name: t.name });
  }
  return map;
}

export async function loadPaymentMethods(
  supabase: SupabaseClient
): Promise<PaymentMethod[]> {
  const { data, error } = await supabase
    .from("payment_methods")
    .select("id, name")
    .order("name", { ascending: true });
  if (error) return [];
  return (data || []) as PaymentMethod[];
}

function attachTransportMeta(
  order: AdminOrder,
  transports: Map<string, AdminTransport>
): AdminOrder {
  const orderTransportId = String(order.transport_id || "").trim();
  const customer = Array.isArray(order.customers)
    ? order.customers[0]
    : order.customers;
  const customerTransportId = String(customer?.transport_id || "").trim();
  const transportId = orderTransportId || customerTransportId;
  const transport = transportId ? transports.get(transportId) : null;
  let transportName = transport?.name ?? null;

  // Badge Retira local solo si el pedido es del tablero Retiro (botón Local,
  // caja, deferred 36 h). No forzar por geo ni por el transporte del perfil.
  if (isLocalPickupBoardOrder({ ...order, transportName })) {
    transportName = "Retira local";
  }

  return {
    ...order,
    transportName,
    transportBadgeClass: getTransportBadgeClass(transportName),
  };
}

export async function enrichOrders(
  supabase: SupabaseClient | null,
  orders: AdminOrder[],
  warehouseIds: WarehouseIds,
  transports: Map<string, AdminTransport>
): Promise<AdminOrder[]> {
  const withWarehouses = await enrichOrderItemsWithWarehouseLabels(
    supabase,
    orders,
    warehouseIds
  );
  const withOffers = await enrichOrderItemsWithOfferFlags(supabase, withWarehouses);
  return withOffers.map((o) => attachTransportMeta(o, transports));
}

export async function fetchOrdersInitial(
  supabase: SupabaseClient,
  scope: BoardScope = "shipping"
): Promise<AdminOrder[]> {
  const [warehouseIds, transports] = await Promise.all([
    loadWarehouses(supabase),
    loadTransports(supabase),
  ]);

  // Retiro: lista propia por SQL (ver fetchRetiroOrdersDirect), no depende
  // del pool paginado de operativos que puede cortar a los 2000 más nuevos.
  if (scope === "local_pickup") {
    return fetchRetiroOrdersDirect(supabase, warehouseIds, transports);
  }

  // Estados finales: no viven en el Kanban operativo ("sent"/"devolución").
  // "expired" SÍ se incluye: getOrderKanbanColumn lo manda a "Vencido" para
  // avisar a la clienta y "Desarmar"/archivar (ver auditoría 2026-09-15 / columna Vencido).
  // "cancelled" (a nivel pedido) también sigue incluido -- se resuelve vía
  // orderHasCancelledItems() y aparece en la columna "Cancelados" con acción "Desarmar".
  let keys = await fetchOperationalOrderRows(supabase, ORDER_BOARD_KEY_SELECT);
  if (keys.error && !keys.data?.length) {
    console.error("fetchOrdersInitial board-key error:", formatQueryError(keys.error) || keys.error);
    keys = await fetchOperationalOrderRows(supabase, ORDER_SELECT);
    if (keys.error && isMissingWhatsappInvalidColumnError(keys.error)) {
      keys = await fetchOperationalOrderRows(supabase, ORDER_SELECT_WITHOUT_WA_INVALID);
    }
    if (keys.error && isMissingInboxColumnError(keys.error)) {
      keys = await fetchOperationalOrderRows(supabase, ORDER_SELECT_WITHOUT_INBOX);
    }
    if (keys.error && !keys.data?.length) {
      console.error("fetchOrdersInitial fallback error:", formatQueryError(keys.error) || keys.error);
      return [];
    }
    const enrichedFallback = await enrichOrders(
      supabase,
      (keys.data || []) as AdminOrder[],
      warehouseIds,
      transports
    );
    return filterOrdersByBoardScope(enrichedFallback, scope, { warehouseIds }).filter(
      (order) => !isFinalOrderStatus(order)
    );
  }

  const keyRows = (keys.data || []) as AdminOrder[];
  const scopedIds = filterOrdersByBoardScope(
    keyRows.map((order) => attachTransportMeta(order, transports)),
    scope,
    { warehouseIds }
  )
    .filter((order) => !isFinalOrderStatus(order))
    .map((order) => order.id);

  if (!scopedIds.length) return [];

  let full = await fetchOrdersByIdsWithFallbacks(supabase, scopedIds);
  if (full.error && !full.data.length) {
    console.error("fetchOrdersInitial hydrate error:", full.error);
    return [];
  }

  const enriched = await enrichOrders(
    supabase,
    full.data as AdminOrder[],
    warehouseIds,
    transports
  );
  return filterOrdersByBoardScope(enriched, scope, { warehouseIds }).filter(
    (order) => !isFinalOrderStatus(order)
  );
}

export async function fetchOrderById(
  supabase: SupabaseClient,
  orderId: string
): Promise<AdminOrder | null> {
  const [warehouseIds, transports] = await Promise.all([
    loadWarehouses(supabase),
    loadTransports(supabase),
  ]);

  const { data, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT)
    .eq("id", orderId)
    .maybeSingle();

  let row: unknown = data;
  if (error) {
    if (isMissingWhatsappInvalidColumnError(error)) {
      const fallback = await supabase
        .from("orders")
        .select(ORDER_SELECT_WITHOUT_WA_INVALID)
        .eq("id", orderId)
        .maybeSingle();
      if (fallback.error || !fallback.data) {
        if (isMissingInboxColumnError(fallback.error)) {
          const inboxFallback = await supabase
            .from("orders")
            .select(ORDER_SELECT_WITHOUT_INBOX)
            .eq("id", orderId)
            .maybeSingle();
          if (inboxFallback.error || !inboxFallback.data) return null;
          row = inboxFallback.data;
        } else {
          return null;
        }
      } else {
        row = fallback.data;
      }
    } else if (isMissingInboxColumnError(error)) {
      const fallback = await supabase
        .from("orders")
        .select(ORDER_SELECT_WITHOUT_INBOX)
        .eq("id", orderId)
        .maybeSingle();
      if (fallback.error || !fallback.data) return null;
      row = fallback.data;
    } else {
      return null;
    }
  }
  if (!row) return null;

  const enriched = await enrichOrders(
    supabase,
    [row as AdminOrder],
    warehouseIds,
    transports
  );
  return enriched[0] ?? null;
}

function generateOperationId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  const nowHex = Date.now().toString(16).padStart(12, "0");
  const randHex = Math.random().toString(16).slice(2).padEnd(20, "0").slice(0, 20);
  return `${nowHex.slice(0, 8)}-${nowHex.slice(8, 12)}-4${randHex.slice(0, 3)}-a${randHex.slice(3, 6)}-${randHex.slice(6, 18)}`;
}

export async function rpcMarkOrderItemsPicked(
  supabase: SupabaseClient,
  itemIds: string[],
  action = "pick_all"
) {
  const { data, error } = await supabase.rpc("rpc_mark_order_items_picked", {
    p_order_item_ids: itemIds,
    p_operation_id: generateOperationId(),
    p_request: { source: "nj/admin/orders", action },
  });
  if (error) throw error;
  return data;
}

export async function rpcUpdateOrderItemStatus(
  supabase: SupabaseClient,
  itemId: string,
  status: string,
  checkedBy: string
) {
  const { data, error } = await supabase.rpc("rpc_update_order_item_status", {
    p_item_id: itemId,
    p_status: status,
    p_checked_by: checkedBy,
  });
  if (error) throw error;
  return data;
}

/**
 * Corrige un pedido 'expired' que en la práctica ya se resolvió (enviado o
 * entregado fuera del sistema, ej. WhatsApp) pero el cron lo dejó vencido.
 * Solo cambia status/closed_at, no toca stock ni ítems (ver auditoría
 * 2026-09-15, caso Palomo Juana A56173).
 */
export async function rpcMarkExpiredOrderSent(supabase: SupabaseClient, orderId: string) {
  const { data, error } = await supabase.rpc("rpc_admin_mark_expired_order_sent", {
    p_order_id: orderId,
  });
  if (error) throw error;
  return data;
}

/**
 * Suma cuánto stock real (order_item_stock_sources) devolvería desarmar estos
 * ítems -- se le muestra al admin antes de confirmar "Desarmar" en un pedido
 * 'expired'. Desde 367 el vencimiento conserva las fuentes hasta el desarme;
 * los vencidos anteriores ya no tienen fuentes. Ver auditoría 2026-09-15.
 */
export async function fetchPendingStockReturnQty(
  supabase: SupabaseClient,
  itemIds: string[]
): Promise<number> {
  if (!itemIds.length) return 0;
  const { data, error } = await supabase
    .from("order_item_stock_sources")
    .select("qty")
    .in("order_item_id", itemIds);
  if (error) {
    console.error("fetchPendingStockReturnQty error:", error);
    return 0;
  }
  return (data || []).reduce((sum, row) => sum + Math.max(Number(row.qty) || 0, 0), 0);
}

/**
 * Marca un ítem "sin stock". A diferencia de rpcUpdateOrderItemStatus, si el
 * ítem ya tenía una reserva real de stock (order_item_stock_sources), la da
 * de baja (libera reserved_qty, borra las fuentes, deja rastro en
 * stock_history) SIN sumar nada a variant_size_warehouse_stock -- porque el
 * producto marcado "sin stock" no existe físicamente para devolver (ver
 * auditoría 2026-09-15, A56971/A56917).
 */
export async function rpcMarkItemMissing(supabase: SupabaseClient, itemId: string) {
  const { data, error } = await supabase.rpc("rpc_admin_mark_item_missing", {
    p_item_id: itemId,
  });
  if (error) throw error;
  return data;
}

export async function rpcSplitOrderItemStatus(
  supabase: SupabaseClient,
  itemId: string,
  nPicked: number,
  nWaiting: number,
  nMissing: number,
  checkedBy: string
) {
  const { data, error } = await supabase.rpc("rpc_split_order_item_status", {
    p_item_id: itemId,
    p_n_picked: nPicked,
    p_n_waiting: nWaiting,
    p_n_missing: nMissing,
    p_checked_by: checkedBy,
  });
  if (error) throw error;
  return data;
}

export async function rpcMarkOrderItemWaitingSource(
  supabase: SupabaseClient,
  itemId: string,
  sourceCode: "general" | "venta-publico",
  checkedBy: string
) {
  const { data, error } = await supabase.rpc("rpc_mark_order_item_waiting_source", {
    p_item_id: itemId,
    p_source_code: sourceCode,
    p_checked_by: checkedBy,
  });
  if (error) throw error;
  return data;
}

export async function emitCustomerOrderNotification(
  supabase: SupabaseClient,
  params: {
    customerId: string;
    orderId: string;
    type: string;
    message: string;
    payload?: Record<string, unknown>;
    dedupeTypes?: string[];
  }
) {
  const { customerId, orderId, type, message, payload, dedupeTypes } = params;
  if (!customerId || !type || !message) return;

  if (dedupeTypes?.length) {
    await supabase
      .from("customer_notifications")
      .delete()
      .eq("customer_id", customerId)
      .eq("order_id", orderId)
      .in("type", dedupeTypes);
  }

  await supabase.from("customer_notifications").insert({
    customer_id: customerId,
    order_id: orderId,
    type,
    message,
    payload: payload ?? {},
    read: false,
    read_at: null,
  });
}

export async function rpcCloseOrder(
  supabase: SupabaseClient,
  orderId: string,
  /**
   * Método explícito (admin/PAU: Pagado, Contra Reembolso, Efectivo, Tarjeta…).
   * Si se omite o viene "Pendiente", el servidor asigna por transporte
   * (COD→Contra Reembolso, resto→Pagado). Ver canonical:351.
   */
  paymentMethod?: string | null
) {
  const explicit = String(paymentMethod ?? "").trim();
  const { error } = await supabase.rpc("rpc_close_order", {
    p_order_id: orderId,
    p_payment_method:
      !explicit || explicit.toLowerCase() === "pendiente" ? null : explicit,
  });
  if (error) throw error;
}

/**
 * Cliente pide cerrar (ítems reserved/waiting o retiro local):
 * setea notes.customer_requested_close. Desde 348, si el pedido ya está
 * todo apartado y NO es retiro local, la RPC también cierra (closed).
 */
export type CustomerRequestCloseResult = {
  ok: true;
  order_id: string;
  closed?: boolean;
  pending_items?: number;
  local_pickup?: boolean;
};

export async function rpcCustomerRequestClose(
  supabase: SupabaseClient,
  orderId: string
): Promise<CustomerRequestCloseResult> {
  const { data, error } = await supabase.rpc("rpc_customer_request_close", {
    p_order_id: orderId,
  });
  if (error) throw error;
  const raw = (data ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    order_id: String(raw.order_id ?? orderId),
    closed: raw.closed === true,
    pending_items:
      typeof raw.pending_items === "number" ? raw.pending_items : undefined,
    local_pickup: raw.local_pickup === true,
  };
}

export interface CustomerCancelOrderResult {
  ok: true;
  verified: true;
  idempotent_replay: boolean;
  order_id: string;
  order_number: string | null;
  items_cancelled: number;
  had_picked: boolean;
  order_status: "cancelled" | "deleted";
  order_deleted: boolean;
}

export function parseCustomerCancelOrderResult(
  raw: unknown,
  expectedOrderId: string
): CustomerCancelOrderResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("La cancelación no devolvió una confirmación válida.");
  }

  const value = raw as Record<string, unknown>;
  const status = value.order_status;
  const orderDeleted = value.order_deleted === true;
  const coherentTerminalState =
    (status === "deleted" && orderDeleted) ||
    (status === "cancelled" && !orderDeleted);

  if (
    value.ok !== true ||
    value.verified !== true ||
    value.order_id !== expectedOrderId ||
    !coherentTerminalState
  ) {
    throw new Error(
      "No pudimos verificar que el pedido quedara cancelado. Recargá antes de volver a intentar."
    );
  }

  return {
    ok: true,
    verified: true,
    idempotent_replay: value.idempotent_replay === true,
    order_id: expectedOrderId,
    order_number:
      typeof value.order_number === "string" ? value.order_number : null,
    items_cancelled:
      typeof value.items_cancelled === "number" &&
      Number.isFinite(value.items_cancelled)
        ? value.items_cancelled
        : 0,
    had_picked: value.had_picked === true,
    order_status: status,
    order_deleted: orderDeleted,
  };
}

export async function rpcCustomerCancelOrder(
  supabase: SupabaseClient,
  orderId: string
): Promise<CustomerCancelOrderResult> {
  const { data, error } = await supabase.rpc("rpc_customer_cancel_order", {
    p_order_id: orderId,
  });
  if (error) throw error;
  return parseCustomerCancelOrderResult(data, orderId);
}

export async function rpcSendOrderToLocal(
  supabase: SupabaseClient,
  orderId: string
) {
  const { data, error } = await supabase.rpc("rpc_send_order_to_local", {
    p_order_id: orderId,
  });
  if (error) throw error;
  return data;
}

/**
 * Mueve el pedido al otro Kanban (Pedidos ↔ Retiro) vía notes.kanban_scope.
 * No usa rpc_send_order_to_local (eso copia a local_orders / venta al público).
 */
export async function updateOrderKanbanScope(
  supabase: SupabaseClient,
  orderId: string,
  currentNotes: string | null | undefined,
  targetScope: "shipping" | "local_pickup"
) {
  const patch: Record<string, unknown> = { kanban_scope: targetScope };
  // Pedidos → Retiro: marca origen (amarillo) + timestamp para subir Apartados.
  // Retiro → Pedidos: limpia esas marcas.
  if (targetScope === "local_pickup") {
    patch.retiro_origin = "moved_from_orders";
    patch.moved_to_local_at = new Date().toISOString();
  } else {
    patch.retiro_origin = null;
    patch.moved_to_local_at = null;
  }
  const notes = applyOrderNotesPatch(currentNotes, patch);
  const { data, error } = await supabase
    .from("orders")
    .update({ notes, updated_at: new Date().toISOString() })
    .eq("id", orderId)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) {
    throw new Error("No se pudo mover el pedido. Recargá e intentá de nuevo.");
  }
}

/**
 * Revierte un pedido "closed" a "active" (columna Apartados). Solo admin
 * (a diferencia de rpc_reopen_order, que es exclusiva de la propia clienta).
 * Ya en uso probado en admin/closed-orders.js.
 */
export async function rpcRevertOrderToPicked(
  supabase: SupabaseClient,
  orderId: string
) {
  const { error } = await supabase.rpc("rpc_revert_order_to_picked", {
    p_order_id: orderId,
  });
  if (error) throw error;
}

export async function rpcRemoveOrderItemRestoreStock(
  supabase: SupabaseClient,
  orderItemId: string,
  options?: { restoreStock?: boolean }
) {
  const restoreStock = options?.restoreStock !== false;
  const { data, error } = await supabase.rpc("rpc_remove_order_item_restore_stock", {
    p_order_item_id: orderItemId,
    p_restore_stock: restoreStock,
  });
  if (error) throw error;
  if (!data || data.ok !== true) {
    throw new Error("No se pudo quitar el producto del pedido");
  }
  return data;
}

/**
 * Como rpcRemoveOrderItemRestoreStock, pero para el caso en que el producto
 * cancelado/pendiente de confirmar en Cancelados en realidad no existe en
 * stock: saca el ítem del pedido SIN sumar nada a
 * variant_size_warehouse_stock (ver rpc_admin_remove_cancelled_item_writeoff,
 * auditoría 2026-09-15).
 */
export async function rpcRemoveCancelledItemWriteoff(
  supabase: SupabaseClient,
  orderItemId: string
) {
  const { data, error } = await supabase.rpc("rpc_admin_remove_cancelled_item_writeoff", {
    p_order_item_id: orderItemId,
  });
  if (error) throw error;
  if (!data || data.ok !== true) {
    throw new Error("No se pudo confirmar sin devolver stock");
  }
  return data;
}

export async function rpcCancelOrderFull(
  supabase: SupabaseClient,
  orderId: string
) {
  const { data, error } = await supabase.rpc("rpc_cancel_order_full", {
    p_order_id: orderId,
  });
  if (error) throw error;
  if (!data || data.ok !== true) {
    throw new Error("No se pudo cancelar el pedido");
  }
  return data;
}

/** Desarma el pedido y guarda el motivo (438). El pedido se borra; el motivo queda. */
export async function rpcDismantleOrder(
  supabase: SupabaseClient,
  orderId: string,
  reason: DismantleReasonId,
  detail?: string
) {
  const { data, error } = await supabase.rpc("rpc_admin_dismantle_order", {
    p_order_id: orderId,
    p_reason: reason,
    p_detail: detail?.trim() || null,
  });
  if (error) throw error;
  if (!data || data.ok !== true) {
    throw new Error("No se pudo desarmar el pedido");
  }
  return data;
}

/**
 * Cancela un ítem (cliente o admin). Para `awaiting_apartado` no reingresa stock
 * (nunca se descontó). Para `reserved`/`waiting` sí restaura por fuentes.
 */
export async function rpcCancelOrderItem(
  supabase: SupabaseClient,
  orderItemId: string
) {
  const { data, error } = await supabase.rpc("rpc_cancel_order_item", {
    p_item_id: orderItemId,
  });
  if (error) throw error;
  if (!data || data.applied !== true) {
    throw new Error("No se pudo cancelar el ítem del pedido");
  }
  return data;
}

export async function rpcDeleteEmptyOrder(
  supabase: SupabaseClient,
  orderId: string
) {
  const { error } = await supabase.rpc("rpc_delete_empty_order", {
    p_order_id: orderId,
  });
  if (error) throw error;
}

export async function resolveStockPendingOrderRpc(
  supabase: SupabaseClient,
  order: AdminOrder,
  targetItemId: string
): Promise<AdminOrder | null> {
  const notesObj = parseOrderNotesObject(order.notes);
  const { data: removeData, error: removeError } = await supabase.rpc(
    "rpc_remove_order_item_restore_stock",
    { p_order_item_id: targetItemId, p_restore_stock: true }
  );
  if (removeError) throw removeError;
  if (removeData && removeData.ok === false) {
    throw new Error("No se pudo resolver el conflicto de stock");
  }

  const nextNotes = { ...notesObj };
  delete nextNotes.stock_pending_reason;
  delete nextNotes.stock_pending_at;
  delete nextNotes.stock_pending_source;
  const nextNotesRaw = JSON.stringify(nextNotes);

  const { error: updateError } = await supabase
    .from("orders")
    .update({
      status: "active",
      notes: nextNotesRaw === "{}" ? null : nextNotesRaw,
      updated_at: new Date().toISOString(),
    })
    .eq("id", order.id);

  if (updateError) throw updateError;

  return fetchOrderById(supabase, order.id);
}

/**
 * Existencias que figuran hoy en la web (catálogo público) para una variante+talle.
 * Fuente: variant_sizes.stock_qty — el mismo total que ve la clienta, sincronizado
 * automáticamente desde variant_size_warehouse_stock (trigger 84).
 */
export async function fetchVariantSizeStockQty(
  supabase: SupabaseClient,
  variantId: string,
  size: string
): Promise<number> {
  const normalized = normalizeSizeForStockLookup(size);
  if (!variantId || !normalized) return 0;

  const { data, error } = await supabase
    .from("variant_sizes")
    .select("stock_qty")
    .eq("variant_id", variantId)
    .eq("size", normalized)
    .maybeSingle();

  if (error || !data) return 0;
  return Number(data.stock_qty) || 0;
}

/** Proveedor de fabricación propia: su stock es ficticio a propósito (se fabrica a pedido). */
const OWN_MANUFACTURE_SUPPLIER_CODE = "FYL";

/** Si falla la consulta devuelve false: el control que manda está en la RPC (SQL 435). */
export async function isOwnManufactureVariant(
  supabase: SupabaseClient,
  variantId: string
): Promise<boolean> {
  const { data, error } = await supabase
    .from("product_variants")
    .select("products(suppliers(code))")
    .eq("id", variantId)
    .maybeSingle();
  if (error || !data) return false;
  const row = data as unknown as { products?: { suppliers?: { code?: string } | null } | null };
  return row.products?.suppliers?.code === OWN_MANUFACTURE_SUPPLIER_CODE;
}

function normalizeSizeForStockLookup(size: string | null | undefined): string {
  const trimmed = String(size ?? "").trim();
  if (!trimmed) return "";
  return /^\d+(\.\d+)?$/.test(trimmed) ? trimmed.split(".")[0] : trimmed;
}

/**
 * Lleva a 0 el stock de una variante+talle (todos los depósitos) cuando el admin
 * confirma que no hay existencia real, aunque el sistema mostrara > 0.
 */
export async function rpcZeroVariantSizeStock(
  supabase: SupabaseClient,
  variantId: string,
  size: string,
  orderItemId?: string | null
) {
  const { data, error } = await supabase.rpc("rpc_admin_zero_variant_size_stock", {
    p_variant_id: variantId,
    p_size: size,
    p_order_item_id: orderItemId ?? null,
  });
  if (error) throw error;
  return data;
}

/** Admin: reasignar clienta a Ani o Fati (inbox Pedidos). */
export async function rpcSetKanbanInboxOwner(
  supabase: SupabaseClient,
  customerId: string,
  owner: "ani" | "fati"
) {
  const { data, error } = await supabase.rpc("rpc_set_kanban_inbox_owner", {
    p_customer_id: customerId,
    p_owner: owner,
  });
  if (error) throw error;
  return data as { ok?: boolean; customer_id?: string; owner?: string };
}

/**
 * Clientas del tablero con exactamente 1 pedido (estrella "primera vez").
 * Si la columna aún no existe / error de red → Set vacío.
 */
export async function fetchFirstOrderCustomerIds(
  supabase: SupabaseClient,
  customerIds: string[]
): Promise<Set<string>> {
  const ids = [...new Set(customerIds.filter(Boolean))];
  if (!ids.length) return new Set();

  const { data, error } = await supabase
    .from("orders")
    .select("customer_id")
    .in("customer_id", ids);

  if (error || !data) return new Set();

  const counts = new Map<string, number>();
  for (const row of data) {
    const cid = String(row.customer_id || "").trim();
    if (!cid) continue;
    counts.set(cid, (counts.get(cid) || 0) + 1);
  }

  const first = new Set<string>();
  for (const [cid, n] of counts) {
    if (n === 1) first.add(cid);
  }
  return first;
}
