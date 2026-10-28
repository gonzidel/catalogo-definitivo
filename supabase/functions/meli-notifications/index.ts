/**
 * Edge Function: meli-notifications
 *
 * Recibe los avisos (webhooks) de Mercado Libre del tópico orders_v2. NO confía en el contenido del aviso: solo toma
 * el número de pedido y lo vuelve a leer de la API de ML con el token propio. Luego:
 *   - pedido pagado    -> fn_meli_register_sale: venta de mostrador en FyL a precio de FyL (descuenta stock);
 *   - pedido cancelado -> fn_meli_void_sale: anula esa venta y devuelve el stock.
 * Las dos funciones SQL son idempotentes (ml_order_id único), así que un aviso repetido no duplica nada.
 *
 * Responde 200 siempre que el aviso sea válido (ML reintenta ante errores 5xx). No devuelve datos de ML.
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ML_API = "https://api.mercadolibre.com";

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  let input: any;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "json_invalido" });
  }
  const topic = String(input?.topic ?? "");
  const resource = String(input?.resource ?? "");
  const m = /^\/orders\/(\d{5,20})$/.exec(resource);
  if (!(topic === "orders_v2" || topic === "orders") || !m) return json(200, { ok: true, ignored: true });
  const orderId = m[1];

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data: tok } = await sb.from("meli_oauth_tokens").select("seller_id, access_token, expires_at").limit(1).maybeSingle();
  if (!tok) return json(503, { error: "sin_token" });
  // Solo avisos de NUESTRA cuenta de vendedor.
  if (String(input?.user_id ?? "") !== String(tok.seller_id)) return json(200, { ok: true, ignored: true });
  if (new Date(tok.expires_at).getTime() < Date.now() + 60_000) return json(503, { error: "token_vencido" });

  const res = await fetch(`${ML_API}/orders/${orderId}`, { headers: { Authorization: `Bearer ${tok.access_token}` } });
  if (!res.ok) return json(res.status >= 500 ? 502 : 200, { ok: false, ml_status: res.status });
  const order: any = await res.json();
  if (String(order?.seller?.id ?? "") !== String(tok.seller_id)) return json(200, { ok: true, ignored: true });

  const mlOrderId = String(order.id);
  if (order.status === "paid") {
    const lines = (order.order_items ?? [])
      .map((i: any) => ({ ml_item_id: String(i?.item?.id ?? ""), qty: Number(i?.quantity ?? 0) }))
      .filter((l: any) => l.ml_item_id && l.qty > 0);
    const { data, error } = await sb.rpc("fn_meli_register_sale", { p_ml_order_id: mlOrderId, p_lines: lines });
    if (error) {
      await sb.from("meli_orders").upsert({ ml_order_id: mlOrderId, status: "error", detail: { message: String(error.message).slice(0, 500) } }, { onConflict: "ml_order_id" });
      return json(500, { ok: false, error: "registro_fallido" });
    }
    return json(200, { ok: true, result: data?.status ?? null });
  }
  if (order.status === "cancelled") {
    const { data, error } = await sb.rpc("fn_meli_void_sale", { p_ml_order_id: mlOrderId });
    if (error) return json(500, { ok: false, error: "anulacion_fallida" });
    return json(200, { ok: true, result: data?.status ?? null });
  }
  return json(200, { ok: true, ignored: true, order_status: String(order.status ?? "") });
});
