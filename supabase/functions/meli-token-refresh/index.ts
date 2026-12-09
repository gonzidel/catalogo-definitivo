/**
 * Edge Function: meli-token-refresh
 *
 * Renueva el access token de Mercado Libre antes de que venza. Lo llama pg_cron cada 30 min.
 *
 * Diseno:
 *   - No necesita secreto compartido: solo renueva si al token le quedan menos de 90 min,
 *     asi que una llamada de mas no hace nada. La respuesta nunca incluye tokens.
 *   - El refresh_token de ML es de UN SOLO USO. Al guardar se compara contra el refresh_token
 *     viejo (compare-and-swap) para no pisar una renovacion concurrente.
 *   - Si ML devuelve invalid_grant hay que volver a autorizar la app (ver meli-oauth-callback).
 *
 * Secrets: MELI_APP_ID, MELI_CLIENT_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 * Doc: https://developers.mercadolibre.com.ar/es_ar/autenticacion-y-autorizacion
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ML_API = "https://api.mercadolibre.com";
const REFRESH_WINDOW_MS = 90 * 60 * 1000;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

serve(async (req) => {
  if (req.method !== "POST" && req.method !== "GET") return json(405, { error: "method_not_allowed" });

  const appId = Deno.env.get("MELI_APP_ID");
  const secret = Deno.env.get("MELI_CLIENT_SECRET");
  if (!appId || !secret) {
    console.error("[meli-token-refresh] faltan secrets de configuracion");
    return json(500, { error: "config_incompleta" });
  }

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const { data: rows, error: readErr } = await supabase
    .from("meli_oauth_tokens")
    .select("seller_id, refresh_token, expires_at");
  if (readErr) {
    console.error("[meli-token-refresh] no se pudo leer la tabla", readErr.message);
    return json(500, { error: "lectura_fallida" });
  }

  const results: Array<{ seller_id: number; status: string; error?: string }> = [];

  for (const row of rows ?? []) {
    const msLeft = new Date(row.expires_at).getTime() - Date.now();
    if (msLeft > REFRESH_WINDOW_MS) {
      results.push({ seller_id: row.seller_id, status: "vigente" });
      continue;
    }

    const form = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: appId,
      client_secret: secret,
      refresh_token: row.refresh_token,
    });
    const res = await fetch(`${ML_API}/oauth/token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: form,
    });
    const tok: any = await res.json().catch(() => ({}));

    if (!res.ok || !tok.access_token || !tok.refresh_token) {
      const code = String(tok?.error ?? res.status);
      console.error("[meli-token-refresh] renovacion fallida", row.seller_id, res.status, code);
      await supabase
        .from("meli_oauth_tokens")
        .update({ last_refresh_error: code, last_refresh_error_at: new Date().toISOString() })
        .eq("seller_id", row.seller_id);
      results.push({ seller_id: row.seller_id, status: "error", error: code });
      continue;
    }

    const newRow = {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token,
      scope: tok.scope ?? null,
      expires_at: new Date(Date.now() + Math.max(Number(tok.expires_in ?? 0), 0) * 1000).toISOString(),
      refreshed_at: new Date().toISOString(),
      last_refresh_error: null,
      last_refresh_error_at: null,
    };

    // El refresh_token viejo ya quedo invalido: guardar el nuevo es critico, se reintenta una vez.
    let saved = false;
    for (let attempt = 1; attempt <= 2 && !saved; attempt++) {
      const { data: upd, error: updErr } = await supabase
        .from("meli_oauth_tokens")
        .update(newRow)
        .eq("seller_id", row.seller_id)
        .eq("refresh_token", row.refresh_token)
        .select("seller_id");
      if (!updErr) {
        saved = true;
        if (!upd || upd.length === 0) {
          console.warn("[meli-token-refresh] otra renovacion ya habia guardado tokens nuevos", row.seller_id);
        }
      } else {
        console.error("[meli-token-refresh] no se pudo guardar el token nuevo", attempt, updErr.message);
      }
    }
    results.push({ seller_id: row.seller_id, status: saved ? "renovado" : "error_guardado" });
  }

  const failed = results.some((r) => r.status === "error" || r.status === "error_guardado");
  return json(failed ? 502 : 200, { results });
});
