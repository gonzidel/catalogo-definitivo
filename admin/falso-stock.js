import { requireAuth } from "./admin-auth.js?v=m260607";
import { supabase } from "../scripts/supabase-client.js?v=m260607";

await requireAuth();

const ORIGIN_LABEL = {
  orders: "Orders",
  retiro: "Retiro",
  pau: "PAU",
  public_sales: "Venta público",
};

const listEl = document.getElementById("fs-list");
const emptyEl = document.getElementById("fs-empty");
const errEl = document.getElementById("fs-error");
let status = "open";

function when(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function rowHtml(alert) {
  const times = Number(alert.report_count) > 1 ? ` · avisado ${esc(alert.report_count)} veces` : "";
  const who = alert.reported_by_email ? ` · ${esc(alert.reported_by_email)}` : "";
  const ready =
    status === "open"
      ? `<button type="button" data-id="${esc(alert.id)}">Listo</button>`
      : "";
  const color = alert.color ? esc(alert.color) : "sin color";
  return `
    <article class="fs-row">
      <p>${esc(alert.product_name)} en ${color}, talle ${esc(alert.size)}, está con falso stock. Por favor corregir.</p>
      <p class="fs-meta">${esc(ORIGIN_LABEL[alert.origin] || alert.origin)}${who} · ${esc(when(alert.last_reported_at || alert.created_at))}${times}</p>
      ${ready}
      <p class="fs-fix"><a href="./stock.html">Corregir en Stock</a></p>
    </article>
  `;
}

async function load() {
  errEl.hidden = true;
  listEl.innerHTML = "";
  const { data, error } = await supabase.rpc("rpc_false_stock_list_alerts", { p_status: status });
  if (error) {
    errEl.hidden = false;
    errEl.textContent = error.message || "No se pudieron cargar los avisos.";
    return;
  }
  const alerts = Array.isArray(data?.alerts) ? data.alerts : [];
  emptyEl.hidden = alerts.length > 0;
  emptyEl.textContent = status === "open" ? "No hay avisos abiertos." : "No hay avisos resueltos.";
  listEl.innerHTML = alerts.map(rowHtml).join("");
}

document.getElementById("fs-tabs").addEventListener("click", (event) => {
  const next = event.target?.getAttribute?.("data-status");
  if (!next || next === status) return;
  status = next;
  for (const btn of document.querySelectorAll("#fs-tabs button")) {
    btn.classList.toggle("active", btn.getAttribute("data-status") === status);
  }
  void load();
});

listEl.addEventListener("click", async (event) => {
  const id = event.target?.getAttribute?.("data-id");
  if (!id) return;
  event.target.disabled = true;
  const { error } = await supabase.rpc("rpc_false_stock_resolve_alert", { p_alert_id: id });
  if (error) {
    event.target.disabled = false;
    errEl.hidden = false;
    errEl.textContent = error.message || "No se pudo marcar como listo.";
    return;
  }
  await load();
});

void load();
