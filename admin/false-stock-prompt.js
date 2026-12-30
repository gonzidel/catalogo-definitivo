/**
 * Pregunta de falso stock para PAU y venta público.
 * Cerrar sin responder no registra nada.
 */

const ORIGIN_OK = new Set(["orders", "retiro", "pau", "public_sales"]);

function uniqueItems(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    const variantId = String(item?.variant_id || "").trim();
    const size = String(item?.size || "").trim();
    if (!variantId || !size) continue;
    const key = `${variantId}|${size}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ variant_id: variantId, size });
  }
  return out;
}

function ensureStyles() {
  if (document.getElementById("false-stock-prompt-style")) return;
  const style = document.createElement("style");
  style.id = "false-stock-prompt-style";
  style.textContent = `
    .fsp-back { position: fixed; inset: 0; background: rgba(15,23,42,.45); z-index: 10000;
      display: flex; align-items: flex-end; justify-content: center; padding: 12px; }
    @media (min-width: 640px) { .fsp-back { align-items: center; } }
    .fsp-card { background: #fff; width: min(420px, 100%); border-radius: 12px; padding: 16px;
      box-shadow: 0 12px 40px rgba(0,0,0,.18); }
    .fsp-card h3 { margin: 0 0 8px; font-size: 18px; }
    .fsp-card p { margin: 0 0 12px; font-size: 15px; line-height: 1.35; }
    .fsp-card button, .fsp-card input { width: 100%; min-height: 48px; font-size: 16px; border-radius: 8px; }
    .fsp-card button { margin-bottom: 8px; border: 1px solid #d1d5db; background: #fff; }
    .fsp-card button.primary { background: #111827; color: #fff; border-color: #111827; }
    .fsp-card input { border: 1px solid #d1d5db; padding: 0 10px; margin-bottom: 10px; }
    .fsp-card button small { display: block; font-size: 13px; opacity: .75; }
    .fsp-err { color: #b91c1c; font-size: 13px; margin: 4px 0 0; }
  `;
  document.head.appendChild(style);
}

function askOne(supabase, row, origin, originRef) {
  ensureStyles();
  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.className = "fsp-back";
    const color = row.color ? ` en ${row.color}` : "";
    back.innerHTML = `
      <div class="fsp-card" role="dialog" aria-labelledby="fsp-title">
        <h3 id="fsp-title">¿Queda alguno más en el estante?</h3>
        <p>${escapeHtml(row.product_name || "Producto")}${escapeHtml(color)}, talle ${escapeHtml(row.size)}. Con el que acabás de tomar, el sistema quedó en 0.</p>
        <div class="fsp-choices">
          <button type="button" class="primary" data-act="last">No, no queda ninguno</button>
          <button type="button" data-act="more">Sí, quedan más<small>Cargás cuántos ves</small></button>
          <button type="button" data-act="alert">No sé, que alguien lo revise<small>El stock queda en 0 hasta que lo revisen</small></button>
        </div>
        <div class="fsp-qty" hidden>
          <p>¿Cuántos quedan en el estante? No cuentes el que acabás de tomar.</p>
          <input inputmode="numeric" pattern="[0-9]*" maxlength="4" data-qty />
          <button type="button" class="primary" data-act="save-qty">Guardar cantidad</button>
          <button type="button" data-act="back">Volver</button>
        </div>
        <p class="fsp-err" data-err hidden></p>
      </div>
    `;
    const card = back.querySelector(".fsp-card");
    const choices = back.querySelector(".fsp-choices");
    const qtyBox = back.querySelector(".fsp-qty");
    const err = back.querySelector("[data-err]");
    const input = back.querySelector("[data-qty]");

    const close = () => {
      back.remove();
      resolve();
    };
    back.addEventListener("click", (event) => {
      if (event.target === back) close();
    });

    const showError = (message) => {
      err.hidden = false;
      err.textContent = message;
    };

    const send = async (answer, qty) => {
      card.querySelectorAll("button").forEach((btn) => {
        btn.disabled = true;
      });
      err.hidden = true;
      const { error } = await supabase.rpc("rpc_false_stock_answer", {
        p_variant_id: row.variant_id,
        p_size: row.size,
        p_answer: answer,
        p_qty: answer === "more" ? qty : null,
        p_origin: origin,
        p_origin_ref: originRef,
        p_operation_id: crypto.randomUUID?.() || String(Date.now()),
      });
      if (error) {
        card.querySelectorAll("button").forEach((btn) => {
          btn.disabled = false;
        });
        showError(error.message || "No se pudo guardar la respuesta.");
        return;
      }
      close();
    };

    card.addEventListener("click", (event) => {
      const act = event.target?.closest?.("[data-act]")?.getAttribute("data-act");
      if (!act) return;
      if (act === "more") {
        choices.hidden = true;
        qtyBox.hidden = false;
        input.focus();
        return;
      }
      if (act === "back") {
        qtyBox.hidden = true;
        choices.hidden = false;
        err.hidden = true;
        return;
      }
      if (act === "save-qty") {
        const n = Number(input.value);
        if (!Number.isInteger(n) || n < 1 || n > 9999) {
          showError("Ingresá un entero entre 1 y 9999.");
          return;
        }
        void send("more", n);
        return;
      }
      if (act === "last" || act === "alert") void send(act, null);
    });

    document.body.appendChild(back);
  });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function askFalseStock(supabase, { items, origin, originRef }) {
  try {
    if (!ORIGIN_OK.has(origin)) return;
    const unique = uniqueItems(items);
    if (!unique.length) return;
    const { data, error } = await supabase.rpc("rpc_false_stock_check", { p_items: unique });
    if (error || !Array.isArray(data?.items) || !data.items.length) return;
    for (const row of data.items) {
      if (!row?.variant_id || !row?.size) continue;
      await askOne(supabase, row, origin, originRef || null);
    }
  } catch (err) {
    console.warn("askFalseStock:", err?.message || err);
  }
}
