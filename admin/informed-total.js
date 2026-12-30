/**
 * Antes de despachar: si el total vigente difiere del último informado, mostrarlo
 * con la opción de copiar el aviso actualizado. No envía nada.
 */

import {
  CLOSED_NOTICE_KINDS,
  evaluateInformedTotal,
  loadOrderAmountsEvidence,
  resolveOrderAmounts,
} from "./order-amounts.js?v=m261230";

const CHUNK = 100;
const NOTICE_COLUMNS =
  "id, order_id, kind, message, customer_name, customer_phone, copied_at, dismissed_at, created_at";

const money = (value) => `$${Math.round(Number(value) || 0).toLocaleString("es-AR")}`;

export async function loadClosedNotices(supabase, orderIds) {
  const out = new Map();
  for (let i = 0; i < orderIds.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("admin_order_message_notifications")
      .select(NOTICE_COLUMNS)
      .in("order_id", orderIds.slice(i, i + CHUNK))
      .in("kind", CLOSED_NOTICE_KINDS);
    if (error) throw error;
    for (const row of data || []) {
      if (!out.has(row.order_id)) out.set(row.order_id, []);
      out.get(row.order_id).push(row);
    }
  }
  return out;
}

// Se agrega como fila ya descartada: no toca el aviso pendiente ni su flujo de pago.
async function recordInformedNotice(supabase, template, text) {
  const now = new Date().toISOString();
  const { error } = await supabase.from("admin_order_message_notifications").insert({
    order_id: template.order_id,
    customer_name: template.customer_name || "",
    customer_phone: template.customer_phone,
    kind: template.kind,
    message: text,
    copied_at: now,
    dismissed_at: now,
  });
  if (error) throw error;
}

export async function copyUpdatedNotice(supabase, status) {
  await navigator.clipboard.writeText(status.updatedText);
  try {
    await recordInformedNotice(supabase, status.template, status.updatedText);
    document.dispatchEvent(
      new CustomEvent("fyl:aviso-copiado", { detail: status.template.order_id })
    );
  } catch (error) {
    console.warn("No se pudo registrar el aviso copiado:", error);
    alert("El aviso se copió, pero no quedó registrado como informado. La alerta va a seguir visible.");
  }
}

export function informedTotalHtml(orderId, status) {
  if (!status?.differs) return "";
  const button = status.updatedText
    ? `<button type="button" class="btn" data-copy-updated-notice="${orderId}" style="margin-top: 8px; min-height: 44px; width: 100%; background: #CD844D; color: #fff;">Copiar aviso actualizado</button>`
    : "";
  return `<div role="alert" style="margin-top: 8px; padding: 10px; border: 2px solid #b02a37; border-radius: 8px; background: #fdecee; color: #58151c; font-size: 14px;">
      <div style="font-weight: 700;">⚠️ El total cambió desde el último aviso</div>
      <div>Informado: <strong>${money(status.informed)}</strong><br>Actual: <strong>${money(status.current)}</strong></div>
      ${button}
    </div>`;
}

export async function loadDispatchCheck(supabase, orderId) {
  const { data: order, error } = await supabase
    .from("orders")
    .select("id, status, total_amount, notes, correo_shipping_cost, payment_confirmed_at, invoice_status")
    .eq("id", orderId)
    .single();
  if (error) throw error;
  const evidence = (await loadOrderAmountsEvidence(supabase, [order])).get(order.id);
  const amounts = resolveOrderAmounts(order, evidence);
  if (amounts.unverified) throw new Error("total sin verificar");
  const notices = (await loadClosedNotices(supabase, [order.id])).get(order.id) || [];
  return evaluateInformedTotal(notices, amounts);
}

function askDispatch(supabase, orderId, status) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.setAttribute("data-dispatch-check", "");
    overlay.style.cssText =
      "position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10050;display:flex;align-items:center;justify-content:center;padding:16px;";
    const body = status
      ? informedTotalHtml(orderId, status).replace(/data-copy-updated-notice="[^"]*"/, "data-dispatch-copy")
      : `<div role="alert" style="padding: 10px; border: 2px solid #b02a37; border-radius: 8px; background: #fdecee; color: #58151c;">⚠️ No pude verificar si el total cambió desde el último aviso.</div>`;
    overlay.innerHTML = `
      <div role="dialog" aria-modal="true" aria-label="Revisar el total antes de despachar" style="background:#fff;border-radius:12px;padding:16px;width:100%;max-width:360px;">
        <div style="font-weight:700;margin-bottom:4px;">Antes de despachar</div>
        ${body}
        <div style="display:flex;gap:8px;margin-top:12px;">
          <button type="button" class="btn btn-secondary" data-dispatch-cancel style="flex:1;min-height:44px;">No despachar</button>
          <button type="button" class="btn" data-dispatch-confirm style="flex:1;min-height:44px;background:#fff;border:1px solid #b02a37;color:#b02a37;">Despachar igual</button>
        </div>
      </div>`;
    const close = (result) => {
      overlay.remove();
      resolve(result);
    };
    overlay.addEventListener("click", async (event) => {
      if (event.target.closest("[data-dispatch-cancel]")) return close(false);
      if (event.target.closest("[data-dispatch-confirm]")) return close(true);
      const copy = event.target.closest("[data-dispatch-copy]");
      if (!copy) return;
      copy.disabled = true;
      try {
        await copyUpdatedNotice(supabase, status);
        document
          .querySelectorAll(`[data-copy-updated-notice="${orderId}"]`)
          .forEach((button) => button.closest('[role="alert"]')?.remove());
        // Copiar no despacha: primero hay que mandar el aviso.
        copy.textContent = "Copiado. Mandalo y después despachá.";
      } catch (error) {
        console.error("No se pudo copiar el aviso:", error);
        copy.disabled = false;
        alert("No se pudo copiar el aviso.");
      }
    });
    document.body.appendChild(overlay);
  });
}

/** true si se puede seguir con el despacho. */
export async function confirmDispatchTotal(supabase, orderId) {
  let status;
  try {
    status = await loadDispatchCheck(supabase, orderId);
  } catch (error) {
    console.warn("No se pudo verificar el total informado:", error);
    return askDispatch(supabase, orderId, null);
  }
  if (!status?.differs) return true;
  return askDispatch(supabase, orderId, status);
}
