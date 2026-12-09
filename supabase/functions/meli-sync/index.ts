/**
 * Edge Function: meli-sync
 *
 * Sincroniza con Mercado Libre el estado y la cantidad de los ítems registrados en public.meli_listings
 * (status = 'published'). Se llama por cron cada 5 minutos y no acepta parámetros: la única fuente de la decisión
 * es fn_meli_desired_state (migración 390). Es idempotente.
 *
 * Reglas (NEGOCIO CONFIRMADO 2026-10-27, ver 390_meli_stock_state.sql):
 *  - Estado deseado "paused" (producto oculto, variante inactiva, check de ML quitado, sin stock): pausar el ítem.
 *  - Estado deseado "active": ajustar la cantidad; reactivar SOLO si lo pausó este sync (paused_by_sync) o si
 *    ML lo pausó por falta de stock (out_of_stock). Un ítem pausado a mano en ML no se reactiva solo.
 *  - Productos a demanda (fabricados por FyL): la cantidad vuelve siempre al valor fijo (el stock es "infinito").
 *  - Productos de stock real: una venta en ML todavía no descuenta stock en FyL, así que NO se sube la cantidad
 *    por encima de la que ML ya tiene mientras el stock de FyL no haya cambiado (last_desired_qty); solo se baja,
 *    o se sube cuando el stock de FyL realmente cambió.
 *  - Ítems cerrados, bajo revisión o inactivos en ML: solo se registran, no se tocan.
 *
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. El token sale de meli_oauth_tokens. No devuelve datos de ML.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ML_API = "https://api.mercadolibre.com";
const BATCH = 20;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function ml(path: string, token: string, method = "GET", body?: unknown) {
  const res = await fetch(`${ML_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, body: data };
}

serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data: tok } = await sb.from("meli_oauth_tokens").select("access_token, expires_at").limit(1).maybeSingle();
  if (!tok) return json(503, { error: "sin_token" });
  if (new Date(tok.expires_at).getTime() < Date.now() + 60_000) return json(503, { error: "token_vencido" });
  const token = tok.access_token as string;

  const { data: rows } = await sb.from("meli_listings")
    .select("id, variant_id, size, ml_item_id, ml_status, paused_by_sync, last_desired_qty")
    .eq("status", "published").not("ml_item_id", "is", null)
    .order("last_synced_at", { ascending: true, nullsFirst: true }).limit(BATCH);
  if (!rows?.length) return json(200, { ok: true, checked: 0 });

  const ids = rows.map((r) => r.ml_item_id).join(",");
  const got = await ml(`/items?ids=${ids}&attributes=id,status,sub_status,available_quantity`, token);
  if (got.status !== 200 || !Array.isArray(got.body)) return json(502, { error: "ml_lectura_fallida", status: got.status });
  const live = new Map<string, any>();
  for (const e of got.body) if (e?.code === 200 && e.body?.id) live.set(e.body.id, e.body);

  const summary = { checked: rows.length, paused: 0, activated: 0, quantity: 0, untouched: 0, errors: 0 };

  for (const row of rows) {
    const itemId = row.ml_item_id as string;
    const cur = live.get(itemId);
    const mark = async (patch: Record<string, unknown>) =>
      await sb.from("meli_listings").update({ last_synced_at: new Date().toISOString(), ...patch }).eq("id", row.id);
    if (!cur) { summary.errors++; await mark({ sync_error: "item_no_leido" }); continue; }

    const subs: string[] = Array.isArray(cur.sub_status) ? cur.sub_status : [];
    const { data: dr } = await sb.rpc("fn_meli_desired_state", { p_variant_id: row.variant_id, p_size: row.size });
    const desired = Array.isArray(dr) ? dr[0] : dr;
    if (!desired) { summary.errors++; await mark({ ml_status: cur.status, sync_error: "sin_estado_deseado" }); continue; }

    // Cerrado, bajo revisión, inactivo, etc.: solo se registra.
    if (cur.status !== "active" && cur.status !== "paused") {
      summary.untouched++;
      await mark({ ml_status: cur.status, sync_error: `estado_ml_${cur.status}` });
      continue;
    }

    const wantQty = Number(desired.quantity);
    let action: Record<string, unknown> | null = null;
    let kind: "paused" | "activated" | "quantity" | null = null;

    if (desired.status === "paused") {
      if (cur.status === "active") { action = { status: "paused" }; kind = "paused"; }
    } else {
      const autoQty = desired.stock_mode === "on_demand" ||
        row.last_desired_qty === null || row.last_desired_qty !== wantQty || wantQty < Number(cur.available_quantity);
      const qty = autoQty ? wantQty : Number(cur.available_quantity);
      if (cur.status === "paused") {
        const outOfStock = subs.includes("out_of_stock");
        if (qty > 0 && (row.paused_by_sync || outOfStock)) { action = { available_quantity: qty, status: "active" }; kind = "activated"; }
      } else if (qty !== Number(cur.available_quantity)) {
        action = { available_quantity: qty }; kind = "quantity";
      }
    }

    if (!action) {
      summary.untouched++;
      await mark({ ml_status: cur.status, sync_error: null, last_desired_qty: wantQty });
      continue;
    }

    const r = await ml(`/items/${itemId}`, token, "PUT", action);
    await sb.from("meli_api_probe").insert({ label: `meli_sync_${kind}`, request: `/items/${itemId} ${JSON.stringify(action)}`, status: r.status, body: r.body });
    if (r.status >= 200 && r.status < 300) {
      summary[kind!]++;
      await mark({
        ml_status: r.body?.status ?? cur.status, sync_error: null, last_desired_qty: wantQty,
        paused_by_sync: kind === "paused" ? true : kind === "activated" ? false : row.paused_by_sync,
      });
    } else {
      summary.errors++;
      await mark({ sync_error: `ml_${r.status}:${JSON.stringify(r.body?.message ?? r.body?.error ?? "").slice(0, 300)}` });
    }
  }
  return json(200, { ok: true, ...summary });
});
