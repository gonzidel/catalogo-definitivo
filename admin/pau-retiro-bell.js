// admin/pau-retiro-bell.js — Campana PAU: espera Depósito (tablero Retiro)
// Inversa de public-sales (Pedidos / venta-público): acá solo pedidos de Retiro
// con ítems waiting de depósito (deferred_stock_pending o fuente local/VP).

import { normalizeSize } from "../scripts/utils/size-normalizer.js?v=m260607";
import { isOwnManufactureVariant } from "./own-manufacture.js?v=m261229b";

const RETIRO_EXPLICIT_ORIGINS = new Set(["public_sales", "retiro", "admin_local"]);
const FINAL_ORDER_STATUSES = new Set([
  "closed",
  "sent",
  "devolucion",
  "devolución",
  "cancelled",
  "expired",
]);

function safeText(v) {
  return (v ?? "").toString();
}

function parseOrderNotes(notes) {
  if (notes == null || notes === "") return {};
  if (typeof notes === "object") return notes;
  try {
    const parsed = JSON.parse(String(notes));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Misma regla que nj/lib/orders/board-scope.ts → isLocalPickupBoardOrder */
function isLocalPickupBoardOrder(order) {
  if (!order) return false;
  const notes = parseOrderNotes(order.notes);
  const scope = notes.kanban_scope;
  if (scope === "shipping") return false;
  if (scope === "local_pickup") return true;
  if (notes.mirrored_from_local_order === true) return true;
  const origin = String(notes.retiro_origin || "")
    .trim()
    .toLowerCase();
  if (RETIRO_EXPLICIT_ORIGINS.has(origin)) return true;
  if (order.local_deferred_pickup) return true;
  if (notes.local_pickup_fulfilled_at) return true;
  return false;
}

function sumSourceQty(sources, warehouseId) {
  if (!warehouseId) return 0;
  let total = 0;
  (sources || []).forEach((s) => {
    if (s?.warehouse_id === warehouseId) total += Number(s?.qty || 0) || 0;
  });
  return total;
}

/** Espera depósito Retiro: deferred o waiting solo-VP (kind "local" en waiting-source). */
function isRetiroDepositWaitingItem(oi, order, ventaId, generalId) {
  if (!order || !isLocalPickupBoardOrder(order)) return false;
  const st = safeText(oi?.status).trim().toLowerCase();
  if (st !== "waiting") return false;
  if (oi?.deferred_stock_pending === true) return true;
  if (!ventaId) return false;
  const sources = Array.isArray(oi?.order_item_stock_sources) ? oi.order_item_stock_sources : [];
  const ventaQty = sumSourceQty(sources, ventaId);
  const generalQty = sumSourceQty(sources, generalId);
  return ventaQty > 0 && generalQty === 0;
}

function cloudinaryUrl(url, w = 800) {
  if (!url || typeof url !== "string") return "";
  let u = url.trim();
  if (!u) return "";
  if (u.startsWith("//")) u = `https:${u}`;
  if (u.startsWith("http://")) u = u.replace("http://", "https://");
  if (u.includes("/upload/")) {
    return u.replace("/upload/", `/upload/f_auto,q_auto,c_scale,w_${w}/`);
  }
  return u;
}

/**
 * @param {import("@supabase/supabase-js").SupabaseClient} supabase
 * @param {{ showToast?: (msg: string, ms?: number) => void }} [options]
 */
export function initPauRetiroBell(supabase, options = {}) {
  const showToast = typeof options.showToast === "function" ? options.showToast : () => {};

  const bellWrap = document.getElementById("pau-retiro-bell-wrap");
  const bellBtn = document.getElementById("pau-retiro-bell-btn");
  const bellBadge = document.getElementById("pau-retiro-bell-badge");
  const modal = document.getElementById("pau-retiro-bell-modal");
  const closeModalBtn = document.getElementById("pau-retiro-bell-close");
  const refreshBtn = document.getElementById("pau-retiro-bell-refresh");
  const listEl = document.getElementById("pau-retiro-bell-list");
  const imageModal = document.getElementById("pau-retiro-image-modal");
  const imageModalImg = document.getElementById("pau-retiro-image-modal-img");
  const imageModalStatus = document.getElementById("pau-retiro-image-modal-status");
  const closeImageBtn = document.getElementById("pau-retiro-image-modal-close");
  const closeImageX = document.getElementById("pau-retiro-image-modal-x");

  if (!bellBtn || !modal || !listEl || !supabase) return;

  const itemsById = new Map();
  let warehousesCache = null;
  let ventaPublicoId = null;
  let realtimeChannel = null;
  let refreshDebounce = null;

  async function getWarehousesCached() {
    if (warehousesCache) return warehousesCache;
    const { data: warehouses } = await supabase
      .from("warehouses")
      .select("id, code")
      .in("code", ["general", "venta-publico"]);
    const map = { generalId: null, ventaPublicoId: null };
    (warehouses || []).forEach((w) => {
      if (w.code === "general") map.generalId = w.id;
      if (w.code === "venta-publico") map.ventaPublicoId = w.id;
    });
    warehousesCache = map;
    return map;
  }

  function setBellCount(units) {
    const n = Number(units || 0) || 0;
    const label =
      n <= 0
        ? "Pendientes en depósito (Retiro)"
        : `${n} producto${n === 1 ? "" : "s"} pendiente${n === 1 ? "" : "s"} en depósito`;
    bellBtn.setAttribute("aria-label", label);
    bellBtn.title = label;
    if (!bellBadge) return;
    if (n <= 0) {
      bellBadge.style.display = "none";
      bellBadge.textContent = "0";
      bellWrap?.classList.remove("pau-retiro-bell-wrap--active");
      return;
    }
    bellBadge.style.display = "inline-flex";
    bellBadge.textContent = n > 99 ? "99+" : String(n);
    bellWrap?.classList.add("pau-retiro-bell-wrap--active");
  }

  function getDisplayUnits(oi) {
    if (oi?.deferred_stock_pending === true) {
      return Math.max(0, Number(oi?.quantity || 0) || 0);
    }
    if (ventaPublicoId) {
      const sources = Array.isArray(oi?.order_item_stock_sources) ? oi.order_item_stock_sources : [];
      const v = sumSourceQty(sources, ventaPublicoId);
      if (v > 0) return v;
    }
    return Math.max(0, Number(oi?.quantity || 0) || 0);
  }

  function sumBellUnits(items) {
    return (items || []).reduce((sum, oi) => sum + getDisplayUnits(oi), 0);
  }

  function expandDisplayUnits(items) {
    const rows = [];
    (items || []).forEach((oi) => {
      const units = getDisplayUnits(oi);
      for (let i = 0; i < units; i++) {
        rows.push({ oi, unitIndex: i + 1, units });
      }
    });
    return rows;
  }

  function groupByOrder(items) {
    const map = new Map();
    (items || []).forEach((oi) => {
      const order = oi.orders || {};
      const orderId = order.id || oi.order_id || "unknown";
      if (!map.has(orderId)) {
        map.set(orderId, {
          orderId,
          orderNumber: order.order_number || "",
          customerName: order.customers?.full_name || "",
          items: [],
        });
      }
      map.get(orderId).items.push(oi);
    });
    return Array.from(map.values());
  }

  async function fetchRetiroDepositWaiting() {
    const wh = await getWarehousesCached();
    const generalId = wh?.generalId ?? null;
    const ventaId = wh?.ventaPublicoId ?? null;

    const { data, error } = await supabase
      .from("order_items")
      .select(
        [
          "id",
          "order_id",
          "product_name",
          "color",
          "size",
          "quantity",
          "status",
          "variant_id",
          "imagen",
          "created_at",
          "deferred_stock_pending",
          "orders(id, order_number, status, customer_id, local_deferred_pickup, notes, customers(full_name))",
          "order_item_stock_sources(qty, warehouse_id)",
        ].join(",")
      )
      .eq("status", "waiting");

    if (error) throw error;

    const rows = Array.isArray(data) ? data : [];
    const filtered = rows.filter((oi) => {
      const order = oi.orders;
      if (!order) return false;
      const orderStatus = safeText(order.status).trim().toLowerCase();
      if (FINAL_ORDER_STATUSES.has(orderStatus)) return false;
      const qty = Number(oi.quantity || 0) || 0;
      if (qty <= 0) return false;
      return isRetiroDepositWaitingItem(oi, order, ventaId, generalId);
    });

    return { items: filtered, ventaPublicoId: ventaId };
  }

  function renderList(items) {
    itemsById.clear();
    (items || []).forEach((oi) => {
      if (oi?.id) itemsById.set(oi.id, oi);
    });
    const groups = groupByOrder(items);
    if (groups.length === 0) {
      listEl.innerHTML =
        `<div class="pau-retiro-bell-empty">No hay productos pendientes en depósito (Retiro).</div>`;
      return;
    }

    listEl.innerHTML = groups
      .map((g) => {
        const header = `
        <div class="pau-retiro-order__meta">
          <div class="pau-retiro-order__meta-main">
            <span class="pau-retiro-order__customer">${safeText(g.customerName) || "Cliente"}</span>
            <span class="pau-retiro-order__number">${g.orderNumber ? `· ${safeText(g.orderNumber)}` : ""}</span>
          </div>
          <span class="pau-retiro-order__chip">Depósito</span>
        </div>`;

        const unitsHtml = expandDisplayUnits(g.items || [])
          .map(({ oi, unitIndex, units }) => {
            const name = safeText(oi.product_name) || "Producto";
            const color = safeText(oi.color) || "-";
            const size = safeText(oi.size) || "-";
            const unitLabel =
              units > 1
                ? ` <span class="pau-retiro-item__unit-tag">(${unitIndex}/${units})</span>`
                : "";
            return `
            <li class="pau-retiro-item">
              <span class="pau-retiro-item__text">${name} · ${color} · ${size} ×1${unitLabel}</span>
              <button type="button" class="pau-retiro-image-btn" data-pau-retiro-image="1" data-order-item-id="${oi.id}" aria-label="Ver imagen de ${name}" title="Ver imagen">
                <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"></circle>
                  <line x1="16.5" y1="16.5" x2="21" y2="21" stroke="currentColor" stroke-width="2" stroke-linecap="round"></line>
                </svg>
              </button>
              <div class="pau-retiro-item__actions">
                <button type="button" class="pau-retiro-icon-btn pau-retiro-icon-btn--ok" data-pau-retiro-action="confirm" data-order-item-id="${oi.id}" aria-label="Apartar 1 unidad" title="Apartar">✓</button>
                <button type="button" class="pau-retiro-icon-btn pau-retiro-icon-btn--wait" data-pau-retiro-action="factory" data-order-item-id="${oi.id}" aria-label="Pasar a espera de fábrica (1 unidad)" title="Espera de fábrica">
                  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"></circle>
                    <polyline points="12 7 12 12 16 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></polyline>
                  </svg>
                </button>
                <button type="button" class="pau-retiro-icon-btn pau-retiro-icon-btn--no" data-pau-retiro-action="reject" data-order-item-id="${oi.id}" aria-label="Sin stock (1 unidad)" title="Sin stock">✕</button>
              </div>
            </li>`;
          })
          .join("");

        return `<div class="pau-retiro-order">${header}<ul class="pau-retiro-items">${unitsHtml}</ul></div>`;
      })
      .join("");
  }

  function toggleModal(forceOpen = null) {
    const open = forceOpen == null ? !modal.classList.contains("active") : !!forceOpen;
    modal.classList.toggle("active", open);
    modal.setAttribute("aria-hidden", open ? "false" : "true");
    if (open) {
      document.body.style.overflow = "hidden";
      refresh().catch((e) => console.warn("pau-retiro-bell refresh:", e?.message || e));
    } else {
      document.body.style.overflow = "";
    }
  }

  function toggleImageModal(open) {
    if (!imageModal) return;
    imageModal.classList.toggle("active", !!open);
    imageModal.setAttribute("aria-hidden", open ? "false" : "true");
    if (!open && imageModalImg) {
      imageModalImg.removeAttribute("src");
      imageModalImg.style.display = "none";
    }
    if (!open && imageModalStatus) {
      imageModalStatus.textContent = "";
      imageModalStatus.style.display = "none";
    }
  }

  async function fetchItemImageUrl(item) {
    const cached = String(item?.imagen || "").trim();
    if (cached) return cloudinaryUrl(cached, 800);
    const variantId = String(item?.variant_id || "").trim();
    if (!variantId) return null;
    const { data: primary } = await supabase
      .from("variant_images")
      .select("url")
      .eq("variant_id", variantId)
      .eq("position", 1)
      .maybeSingle();
    if (primary?.url) return cloudinaryUrl(primary.url, 800);
    const { data: fallback } = await supabase
      .from("variant_images")
      .select("url")
      .eq("variant_id", variantId)
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle();
    return fallback?.url ? cloudinaryUrl(fallback.url, 800) : null;
  }

  async function openItemImage(item) {
    if (!imageModal) return;
    const label = `${item?.product_name || "Producto"} · ${item?.color || "-"}`;
    toggleImageModal(true);
    if (imageModalStatus) {
      imageModalStatus.textContent = "Cargando imagen…";
      imageModalStatus.style.display = "block";
    }
    if (imageModalImg) {
      imageModalImg.style.display = "none";
      imageModalImg.alt = label;
    }
    try {
      const url = await fetchItemImageUrl(item);
      if (!url) {
        if (imageModalStatus) imageModalStatus.textContent = "Sin imagen disponible";
        return;
      }
      if (imageModalStatus) imageModalStatus.style.display = "none";
      if (imageModalImg) {
        imageModalImg.src = url;
        imageModalImg.style.display = "block";
      }
    } catch (err) {
      console.warn("pau-retiro-bell image:", err?.message || err);
      if (imageModalStatus) {
        imageModalStatus.textContent = "No se pudo cargar la imagen";
        imageModalStatus.style.display = "block";
      }
    }
  }

  async function emitMissingNotification({ customerId, orderId }) {
    if (!customerId || !orderId) return;
    try {
      await supabase
        .from("customer_notifications")
        .delete()
        .eq("customer_id", customerId)
        .eq("order_id", orderId)
        .in("type", ["ORDER_MISSING_ITEMS", "ORDER_ALL_RESERVED"]);
      await supabase.from("customer_notifications").insert({
        customer_id: customerId,
        order_id: orderId,
        type: "ORDER_MISSING_ITEMS",
        message: "1 producto no está disponible. Por favor revisalo en tu pedido.",
        payload: { missingCount: 1, action_url: "/nj/dashboard?tab=active-order" },
        read: false,
        read_at: null,
      });
    } catch (e) {
      console.warn("pau-retiro-bell notify:", e?.message || e);
    }
  }

  async function checkAndOfferZeroStock(variantId, size, orderItemId) {
    try {
      const normalized = normalizeSize(size);
      if (!normalized) return;
      const { data: sizeRow, error } = await supabase
        .from("variant_sizes")
        .select("stock_qty")
        .eq("variant_id", variantId)
        .eq("size", normalized)
        .maybeSingle();
      if (error || !sizeRow) return;
      const stockQty = Number(sizeRow.stock_qty) || 0;
      if (stockQty <= 0) return;
      if (await isOwnManufactureVariant(supabase, variantId)) return;
      const ok = confirm(
        `En la web todavía figuran ${stockQty} en existencia de este producto (talle ${normalized}).\n` +
          "Como ya confirmaste que no hay stock real, ¿querés llevarlas a 0?"
      );
      if (!ok) return;
      const { error: zeroError } = await supabase.rpc("rpc_admin_zero_variant_size_stock", {
        p_variant_id: variantId,
        p_size: normalized,
        p_order_item_id: orderItemId || null,
      });
      if (zeroError) throw zeroError;
    } catch (e) {
      console.warn("pau-retiro-bell zero stock:", e?.message || e);
    }
  }

  async function handleAction(action, orderItemId) {
    const a = safeText(action).trim().toLowerCase();

    if (a === "factory") {
      const {
        data: { user },
        error: userErr,
      } = await supabase.auth.getUser();
      if (userErr || !user?.id) throw new Error("Sesión no disponible");
      const { error } = await supabase.rpc("rpc_split_order_item_unit_to_waiting_source", {
        p_item_id: orderItemId,
        p_qty: 1,
        p_source_code: "general",
        p_checked_by: user.id,
      });
      if (error) throw error;
      await refresh();
      return;
    }

    const nextStatus = a === "confirm" ? "picked" : a === "reject" ? "missing" : null;
    if (!nextStatus) return;

    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser();
    if (userErr || !user?.id) throw new Error("Sesión no disponible");

    const { data: itemRow, error: itemErr } = await supabase
      .from("order_items")
      .select("id, quantity, order_id, status, variant_id, size, orders(customer_id)")
      .eq("id", orderItemId)
      .maybeSingle();
    if (itemErr || !itemRow) throw new Error("Ítem no encontrado");

    const qty = Math.max(0, Number(itemRow.quantity || 0) || 0);
    if (qty <= 0) throw new Error("Ítem sin unidades");

    const customerId = itemRow.orders?.customer_id || null;
    const orderId = itemRow.order_id || null;

    if (qty > 1) {
      const pPicked = nextStatus === "picked" ? 1 : 0;
      const pMissing = nextStatus === "missing" ? 1 : 0;
      const pWaiting = qty - pPicked - pMissing;
      const { error } = await supabase.rpc("rpc_split_order_item_status", {
        p_item_id: orderItemId,
        p_n_picked: pPicked,
        p_n_waiting: pWaiting,
        p_n_missing: pMissing,
        p_checked_by: user.id,
      });
      if (error) throw error;
    } else if (nextStatus === "picked") {
      const { error } = await supabase.rpc("rpc_mark_order_items_picked", {
        p_order_item_ids: [orderItemId],
        p_operation_id: crypto.randomUUID?.() || String(Date.now()),
        p_request: { source: "admin/pau", action: "retiro_deposit_confirm" },
      });
      if (error) throw error;
    } else {
      const { error } = await supabase.rpc("rpc_update_order_item_status", {
        p_item_id: orderItemId,
        p_status: nextStatus,
        p_checked_by: user.id,
      });
      if (error) throw error;
    }

    if (nextStatus === "missing" && customerId && orderId) {
      await emitMissingNotification({ customerId, orderId });
    }
    if (nextStatus === "missing" && itemRow.variant_id && itemRow.size) {
      await checkAndOfferZeroStock(itemRow.variant_id, itemRow.size, orderItemId);
    }

    await refresh();
  }

  async function refresh() {
    const { items, ventaPublicoId: ventaId } = await fetchRetiroDepositWaiting();
    ventaPublicoId = ventaId;
    setBellCount(sumBellUnits(items));
    if (modal.classList.contains("active")) {
      renderList(items);
    }
  }

  function scheduleRefreshFromRealtime() {
    if (refreshDebounce) clearTimeout(refreshDebounce);
    refreshDebounce = setTimeout(() => {
      refreshDebounce = null;
      refresh().catch((e) => console.warn("pau-retiro-bell realtime:", e?.message || e));
    }, 400);
  }

  function setupRealtime() {
    if (realtimeChannel) return;
    try {
      realtimeChannel = supabase
        .channel("pau-retiro-deposit-waiting")
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "order_items" },
          () => scheduleRefreshFromRealtime()
        )
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "orders" },
          () => scheduleRefreshFromRealtime()
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "order_item_stock_sources" },
          () => scheduleRefreshFromRealtime()
        )
        .subscribe((status) => {
          if (status === "CHANNEL_ERROR") {
            console.warn("PAU campana Retiro: error de canal Realtime");
          }
        });
    } catch (e) {
      console.warn("pau-retiro-bell realtime setup:", e?.message || e);
    }
  }

  bellBtn.addEventListener("click", () => toggleModal());
  closeModalBtn?.addEventListener("click", () => toggleModal(false));
  refreshBtn?.addEventListener("click", () => {
    refresh().catch((e) => {
      console.warn(e);
      showToast(e?.message || "No se pudo refrescar");
    });
  });
  modal.addEventListener("click", (e) => {
    if (e.target === modal) toggleModal(false);
  });
  closeImageBtn?.addEventListener("click", () => toggleImageModal(false));
  closeImageX?.addEventListener("click", () => toggleImageModal(false));
  imageModal?.addEventListener("click", (e) => {
    if (e.target === imageModal) toggleImageModal(false);
  });

  listEl.addEventListener("click", async (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    const imageBtn = target.closest("[data-pau-retiro-image]");
    if (imageBtn) {
      const id = imageBtn.getAttribute("data-order-item-id");
      const item = id ? itemsById.get(id) : null;
      if (item) openItemImage(item);
      return;
    }

    const actionBtn = target.closest("[data-pau-retiro-action]");
    if (!actionBtn) return;
    const action = actionBtn.getAttribute("data-pau-retiro-action");
    const id = actionBtn.getAttribute("data-order-item-id");
    if (!action || !id) return;

    actionBtn.disabled = true;
    try {
      await handleAction(action, id);
    } catch (err) {
      console.warn("pau-retiro-bell action:", err?.message || err);
      showToast(err?.message || "No se pudo actualizar el ítem");
    } finally {
      actionBtn.disabled = false;
    }
  });

  setupRealtime();
  refresh().catch((e) => console.warn("pau-retiro-bell init:", e?.message || e));
}
