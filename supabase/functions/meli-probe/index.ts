/**
 * Edge Function: meli-probe
 *
 * Sondea la API de Mercado Libre para un producto y un precio, y guarda las respuestas
 * crudas en public.meli_api_probe (se leen por SQL). No devuelve datos de ML ni tokens.
 *
 * Solo lectura sobre ML: listing_prices, shipping_options/free y special_installments.
 * Entrada: POST { product_id: uuid, category_id: "MLA123", price: number, listing_type_id?: string }
 * Limite: 40 sondeos por hora. Las entradas se validan de forma estricta.
 *
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (automaticos). El token sale de meli_oauth_tokens.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ML_API = "https://api.mercadolibre.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CATEGORY_RE = /^MLA\d{1,10}$/;
const LISTING_TYPES = new Set(["gold_pro", "gold_special", "gold_premium", "gold", "silver", "bronze", "free"]);
const MAX_PER_HOUR = 40;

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

  const productId = String(input?.product_id ?? "");
  const categoryId = String(input?.category_id ?? "");
  const price = Number(input?.price);
  const listingType = String(input?.listing_type_id ?? "gold_pro");
  if (!UUID_RE.test(productId)) return json(400, { error: "product_id_invalido" });
  if (!CATEGORY_RE.test(categoryId)) return json(400, { error: "category_id_invalido" });
  if (!Number.isFinite(price) || price < 1000 || price > 5_000_000) return json(400, { error: "price_invalido" });
  if (!LISTING_TYPES.has(listingType)) return json(400, { error: "listing_type_invalido" });

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count } = await supabase
    .from("meli_api_probe")
    .select("id", { count: "exact", head: true })
    .gte("created_at", since);
  if ((count ?? 0) >= MAX_PER_HOUR * 3) return json(429, { error: "limite_por_hora" });

  const { data: prod, error: prodErr } = await supabase
    .from("products")
    .select("width_cm, height_cm, length_cm, weight_kg")
    .eq("id", productId)
    .maybeSingle();
  if (prodErr || !prod) return json(404, { error: "producto_no_encontrado" });
  if (!prod.weight_kg || !prod.width_cm || !prod.height_cm || !prod.length_cm) {
    return json(422, { error: "producto_sin_peso_o_medidas" });
  }

  const { data: tok } = await supabase
    .from("meli_oauth_tokens")
    .select("seller_id, access_token, expires_at")
    .limit(1)
    .maybeSingle();
  if (!tok) return json(503, { error: "sin_token" });
  if (new Date(tok.expires_at).getTime() < Date.now() + 60_000) return json(503, { error: "token_vencido" });

  const grams = Math.round(Number(prod.weight_kg) * 1000);
  const dims = `${Number(prod.height_cm)}x${Number(prod.width_cm)}x${Number(prod.length_cm)},${grams}`;

  const calls: Array<{ label: string; path: string }> = [
    {
      label: "listing_prices",
      path: `/sites/MLA/listing_prices?price=${price}&listing_type_id=${listingType}&category_id=${categoryId}` +
        `&currency_id=ARS&billable_weight=${grams}&shipping_mode=me2&logistic_type=drop_off`,
    },
    {
      label: "shipping_options_free",
      path: `/users/${tok.seller_id}/shipping_options/free?dimensions=${encodeURIComponent(dims)}&verbose=true` +
        `&item_price=${price}&listing_type_id=${listingType}&mode=me2&condition=new&logistic_type=drop_off` +
        `&free_shipping=true&category_id=${categoryId}&currency_id=ARS`,
    },
    {
      label: "special_installments",
      path: `/special_installments/campaigns?category_id=${categoryId}&channel=marketplace`,
    },
  ];

  const rows = [];
  for (const c of calls) {
    const res = await fetch(`${ML_API}${c.path}`, { headers: { Authorization: `Bearer ${tok.access_token}` } });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    rows.push({ product_id: productId, label: c.label, request: c.path, status: res.status, body });
  }

  const { error: insErr } = await supabase.from("meli_api_probe").insert(rows);
  if (insErr) {
    console.error("[meli-probe] no se pudo guardar", insErr.message);
    return json(500, { error: "guardado_fallido" });
  }
  return json(200, { ok: true, stored: rows.length, statuses: rows.map((r) => r.status) });
});
