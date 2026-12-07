/**
 * Edge Function: meli-onboard
 *
 * Alta automática (migración 396). Se llama por cron cada 2 minutos, SIN parámetros. En cada vuelta procesa hasta
 * MAX_PRODUCTS productos (con un tope de tiempo), uno tras otro. Para cada producto habilitado para Mercado Libre con
 * datos completos y variantes activas sin ítems (fn_meli_onboard_next):
 *   1) valida categoría (no "a revisar") y tabla de talles de largo del pie;
 *   2) si falta la guía de talles en ML (género x marca), pide crearla (meli_size_charts 'pending' + meli-chart)
 *      y corta la vuelta: la próxima sigue cuando exista;
 *   3) calcula el precio de cada color con consultas REALES a ML (listing_prices y shipping_options/free) para que
 *      lo recibido sea el precio de FyL con redondeo y +2 % de tolerancia (price.ts); si ningún precio redondo
 *      cae en la ventana NO publica y lo anota en meli_onboard_issues;
 *   4) carga las filas `pending` de meli_listings. La publicación (activa) la hace meli-publish por cron.
 * Cualquier problema se anota en meli_onboard_issues (la alerta por WhatsApp lee esa tabla) y no se publica nada de
 * ese producto. Idempotente ante corridas solapadas (filas con upsert ignoreDuplicates; guía con clave única).
 * No devuelve datos de ML. Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { solvePrice } from "./price.ts";
import { gateNewGuideOrPublish, isGuidePublishPaused } from "../_shared/guide-guard.ts";

const ML_API = "https://api.mercadolibre.com";
const LISTING_TYPE = "gold_pro";
const MAX_PRODUCTS = 3;
const TIME_BUDGET_MS = 90_000;
/** Dominio de la guía de talles de ML por categoría (solo las verificadas). Una guía es por dominio. */
const CHART_DOMAIN: Record<string, string> = { MLA416005: "SANDALS_AND_CLOGS", MLA415194: "HEELS_AND_WEDGES", MLA415192: "FLATS" };

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function mlGet(path: string, token: string) {
  const res = await fetch(`${ML_API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  let body: any = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

type Outcome = { status: "none" } | { status: "queued"; queued: number } | { status: "issue"; kind: string } | { status: "waiting" } | { status: "error" };

async function onboardOne(sb: any, token: string, sellerId: string | number): Promise<Outcome> {
  const { data: job, error: jobErr } = await sb.rpc("fn_meli_onboard_next");
  if (jobErr) return { status: "error" };
  if (!job) return { status: "none" };

  const productId = job.product_id as string;
  const issue = async (kind: string, detail: string): Promise<Outcome> => {
    await sb.from("meli_onboard_issues").upsert(
      { product_id: productId, kind, detail: detail.slice(0, 500), last_seen_at: new Date().toISOString(), resolved_at: null },
      { onConflict: "product_id,kind" },
    );
    return { status: "issue", kind };
  };

  if (!job.ml_category_id) return await issue("sin_categoria", `Tag1/Tag2 sin categoría de ML (producto ${job.name})`);
  if (job.category_review) return await issue("categoria_a_revisar", `Categoría ${job.ml_category_id} marcada para revisar (producto ${job.name})`);
  if (job.measure_type !== "largo_pie" && job.measure_type !== "largo_plantilla") return await issue("tabla_de_talles_tipo_desconocido", `Tipo de tabla de talles desconocido (producto ${job.name})`);
  const domain = CHART_DOMAIN[job.ml_category_id as string];
  if (!domain) return await issue("guia_de_talles_dominio_desconocido", `Sin dominio de guía de talles para ${job.ml_category_id} (producto ${job.name})`);

  // 2) Gate conservador: si hay publicaciones con guía histórica no verificada / indeterminada,
  // no crear guía nueva ni encolar altas (stock sync no se toca).
  const gate = await gateNewGuideOrPublish(sb, productId, job.guide_content_hash ?? null);
  if (!gate.ok) return await issue(gate.kind, gate.detail);

  // Guía ML: con hash SOLO por guide_content_hash. Sin hash: legado por version.
  // Nunca recreación masiva: si el producto ya publica y el gate pasó, reutiliza verified.
  let chart: { id: string; status: string; error?: string | null } | null = null;
  if (gate.reuseGuideId) {
    const { data } = await sb.from("meli_size_charts").select("id, status, error").eq("id", gate.reuseGuideId).maybeSingle();
    chart = data;
  }
  if (!chart && job.guide_content_hash) {
    const { data } = await sb.from("meli_size_charts").select("id, status, error")
      .eq("size_chart_id", job.size_chart_id).eq("guide_content_hash", job.guide_content_hash)
      .eq("gender", job.gender).eq("brand", job.brand).eq("domain_id", domain)
      .in("status", ["created", "pending", "error"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    chart = data;
  } else if (!chart) {
    const { data } = await sb.from("meli_size_charts").select("id, status, error")
      .eq("size_chart_id", job.size_chart_id).eq("size_chart_version", job.size_chart_version)
      .eq("gender", job.gender).eq("brand", job.brand).eq("domain_id", domain).maybeSingle();
    chart = data;
  }
  if (!chart) {
    // Solo crear guía nueva si NO hay publicaciones (gate.reason === no_published).
    if (gate.reason !== "no_published") {
      return await issue(
        "guia_historica_pendiente_verificar",
        "Producto con publicaciones: no se crea guía nueva sin identidad verificada compatible.",
      );
    }
    const { error: insErr } = await sb.from("meli_size_charts").insert({
      size_chart_id: job.size_chart_id, size_chart_version: job.size_chart_version, domain_id: domain,
      gender: job.gender, brand: job.brand, status: "pending",
      guide_content_hash: job.guide_content_hash ?? null,
      ml_revision: job.ml_revision ?? null,
      algorithm_id: "mapFootToSizes@v1",
      hash_status: job.guide_content_hash ? "verified" : null,
    });
    if (insErr && !/duplicate|unique/i.test(String(insErr.message ?? insErr))) {
      return await issue("guia_de_talles_error", `No se pudo encolar guía: ${String(insErr.message ?? insErr).slice(0, 300)}`);
    }
    await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/meli-chart`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ process_pending: true }),
    });
    return { status: "waiting" };
  }
  if (chart.status === "pending") return { status: "waiting" };
  if (chart.status === "error") return await issue("guia_de_talles_error", `No se pudo crear la guía de talles: ${String(chart.error ?? "").slice(0, 300)}`);

  // 3) Precio por color con consultas reales.
  const dims = `${Number(job.height_cm)}x${Number(job.width_cm)}x${Number(job.length_cm)},${Number(job.weight_g)}`;
  const quote = async (price: number) => {
    const lp = await mlGet(
      `/sites/MLA/listing_prices?price=${price}&listing_type_id=${LISTING_TYPE}&category_id=${job.ml_category_id}&currency_id=ARS` +
        `&billable_weight=${Number(job.weight_g)}&shipping_mode=me2&logistic_type=drop_off`, token);
    const sh = await mlGet(
      `/users/${sellerId}/shipping_options/free?dimensions=${encodeURIComponent(dims)}&verbose=true&item_price=${price}` +
        `&listing_type_id=${LISTING_TYPE}&mode=me2&condition=new&logistic_type=drop_off&free_shipping=true` +
        `&category_id=${job.ml_category_id}&currency_id=ARS`, token);
    const saleFee = Number(lp.body?.sale_fee_amount);
    const shippingCost = Number(sh.body?.coverage?.all_country?.list_cost);
    if (lp.status !== 200 || sh.status !== 200 || !Number.isFinite(saleFee) || !Number.isFinite(shippingCost)) {
      throw new Error(`cotizacion_fallida:${lp.status}/${sh.status}`);
    }
    return { saleFee, shippingCost };
  };

  const items = job.items as Array<{ variant_id: string; size: string; sku: string; price: string | number }>;
  const priceByFyl = new Map<number, number>();
  try {
    for (const it of items) {
      const target = Number(it.price);
      if (priceByFyl.has(target)) continue;
      if (!(target > 0)) return await issue("precio_fyl_invalido", `Precio de FyL inválido (${it.price}) en ${it.sku}`);
      const sol = await solvePrice({ target, quote });
      if (!sol.withinWindow) {
        return await issue("precio_fuera_de_ventana",
          `Para recibir $ ${target} el mejor precio redondo es $ ${sol.price} (neto $ ${sol.net}, ${sol.overPct.toFixed(1)} %): revisar a mano (producto ${job.name})`);
      }
      priceByFyl.set(target, sol.price);
    }
  } catch (e) {
    return await issue("cotizacion_fallida", String((e as Error).message ?? e));
  }

  // 3b) Foto de detalle de cada color (recorte de una foto real elegido por IA). Si falta, se genera ahora y se sigue en el próximo ciclo.
  const variantIds = [...new Set(items.map((it) => it.variant_id))];
  const missingDetail: string[] = [];
  for (const vid of variantIds) {
    const head = await fetch(`${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/meli-assets/detail/${vid}.jpg`, { method: "HEAD" });
    if (!head.ok) missingDetail.push(vid);
  }
  // Si ya se intentó 2 veces y la foto no se pudo generar (p. ej. IA sin créditos), se publica sin ella: no frena el alta.
  const toTry: string[] = [];
  for (const vid of missingDetail) {
    const { count } = await sb.from("meli_api_probe").select("id", { count: "exact", head: true }).eq("label", "meli_detail_attempt").eq("request", vid);
    if ((count ?? 0) < 2) toTry.push(vid);
  }
  if (toTry.length) {
    await sb.from("meli_api_probe").insert(toTry.map((vid) => ({ label: "meli_detail_attempt", request: vid, status: 0 })));
    try {
      await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/meli-detail-image`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.5", mode: "final", variant_ids: toTry.slice(0, 4) }),
        signal: AbortSignal.timeout(100_000),
      });
    } catch { /* se reintenta en el próximo ciclo */ }
    return { status: "waiting" };
  }

  // 4) Cargar las filas: meli-publish las publica activas.
  const rows = items.map((it) => ({
    variant_id: it.variant_id, size: it.size, sku: it.sku, price: priceByFyl.get(Number(it.price))!, status: "pending",
  }));
  const { error: insErr } = await sb.from("meli_listings").upsert(rows, { onConflict: "variant_id,size", ignoreDuplicates: true });
  if (insErr) return await issue("carga_de_filas_fallida", insErr.message);

  await sb.from("meli_onboard_issues").update({ resolved_at: new Date().toISOString() }).eq("product_id", productId).is("resolved_at", null);
  return { status: "queued", queued: rows.length };
}

serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  if (await isGuidePublishPaused(sb)) {
    return json(200, { ok: true, paused: true, reason: "pause_guide_and_publish" });
  }
  const { data: tok } = await sb.from("meli_oauth_tokens").select("seller_id, access_token, expires_at").limit(1).maybeSingle();
  if (!tok) return json(503, { error: "sin_token" });
  if (new Date(tok.expires_at).getTime() < Date.now() + 60_000) return json(503, { error: "token_vencido" });

  const started = Date.now();
  const summary = { products: 0, queued_items: 0, issues: 0, waiting: false };
  for (let i = 0; i < MAX_PRODUCTS && Date.now() - started < TIME_BUDGET_MS; i++) {
    const r = await onboardOne(sb, tok.access_token as string, tok.seller_id);
    if (r.status === "none" || r.status === "error") break;
    if (r.status === "waiting") { summary.waiting = true; break; }
    if (r.status === "issue") { summary.issues++; continue; }
    summary.products++;
    summary.queued_items += r.queued;
  }
  return json(200, { ok: true, ...summary });
});
