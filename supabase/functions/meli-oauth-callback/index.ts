/**
 * Edge Function: meli-oauth-callback
 *
 * Recibe la redirección de Mercado Libre tras autorizar la app (Authorization Code),
 * cambia el `code` por tokens, los guarda y toma una foto sanitizada de la cuenta.
 *
 * Seguridad:
 *   - `state` debe coincidir con el secret MELI_OAUTH_STATE (comparación en tiempo constante).
 *   - Los tokens nunca salen en la respuesta ni en los logs.
 *   - La foto de la cuenta no guarda documento, email, teléfono ni domicilio completo.
 *
 * Secrets requeridos (Supabase > Edge Functions > Secrets):
 *   MELI_APP_ID, MELI_CLIENT_SECRET, MELI_REDIRECT_URI, MELI_OAUTH_STATE
 *   MELI_CODE_VERIFIER (solo si la app tiene PKCE activado)
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (automáticos)
 *
 * Doc: https://developers.mercadolibre.com.ar/es_ar/autenticacion-y-autorizacion
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ML_API = "https://api.mercadolibre.com";

// Supabase sirve las respuestas de Edge Functions como texto plano, por eso no se arma HTML.
function page(status: number, title: string, body: string): Response {
  return new Response(`${title}\n\n${body}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function mlGet(path: string, token: string): Promise<{ ok: boolean; status: number; data: unknown }> {
  const res = await fetch(`${ML_API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

/** Quita todo dato personal: deja solo lo necesario para decidir configuración. */
function sanitizeUser(raw: any) {
  if (!raw || typeof raw !== "object") return null;
  return {
    id: raw.id ?? null,
    nickname: raw.nickname ?? null,
    site_id: raw.site_id ?? null,
    country_id: raw.country_id ?? null,
    registration_date: raw.registration_date ?? null,
    user_type: raw.user_type ?? null,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    identification_type: raw.identification?.type ?? null,
    state: raw.address?.state ?? null,
    city: raw.address?.city ?? null,
    seller_experience: raw.seller_experience ?? null,
    seller_reputation: raw.seller_reputation
      ? {
          level_id: raw.seller_reputation.level_id ?? null,
          power_seller_status: raw.seller_reputation.power_seller_status ?? null,
          transactions: raw.seller_reputation.transactions ?? null,
        }
      : null,
    status: raw.status ?? null,
  };
}

serve(async (req) => {
  if (req.method !== "GET") return page(405, "Metodo no permitido", "Esta direccion solo recibe la redireccion de Mercado Libre.");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = (url.searchParams.get("state") ?? "").trim();
  const oauthError = url.searchParams.get("error");

  if (oauthError) {
    return page(400, "Autorizacion cancelada", "Mercado Libre informo un error al autorizar. Volve a intentarlo desde el inicio.");
  }

  const appId = Deno.env.get("MELI_APP_ID");
  const secret = Deno.env.get("MELI_CLIENT_SECRET");
  const redirectUri = Deno.env.get("MELI_REDIRECT_URI");
  const expectedState = Deno.env.get("MELI_OAUTH_STATE")?.trim();
  if (!appId || !secret || !redirectUri || !expectedState) {
    console.error("[meli-oauth-callback] faltan secrets de configuracion");
    return page(500, "Configuracion incompleta", "Faltan secrets en el servidor. No se guardo nada.");
  }

  if (!code) {
    return page(400, "Solicitud invalida", "Falta el codigo de autorizacion. Entra al link de autorizacion desde el principio.");
  }
  if (!state || !safeEqual(state, expectedState)) {
    // Solo se loguean largos, nunca los valores.
    console.error("[meli-oauth-callback] state no coincide", { recibido: state.length, esperado: expectedState.length });
    return page(400, "Solicitud invalida", "El parametro state no coincide con el secret MELI_OAUTH_STATE.");
  }

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: appId,
    client_secret: secret,
    code,
    redirect_uri: redirectUri,
  });
  const verifier = Deno.env.get("MELI_CODE_VERIFIER");
  if (verifier) form.set("code_verifier", verifier);

  const tokenRes = await fetch(`${ML_API}/oauth/token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const tokenJson: any = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenJson.access_token || !tokenJson.refresh_token || !tokenJson.user_id) {
    console.error("[meli-oauth-callback] intercambio fallido", tokenRes.status, tokenJson?.error, tokenJson?.error_description);
    return page(502, "No se pudo conectar", `Mercado Libre respondio con error (${tokenJson?.error ?? tokenRes.status}). No se guardo nada.`);
  }

  const sellerId = Number(tokenJson.user_id);
  const expiresInSec = Number(tokenJson.expires_in ?? 0);
  const expiresAt = new Date(Date.now() + Math.max(expiresInSec, 0) * 1000).toISOString();

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const { error: upsertErr } = await supabase.from("meli_oauth_tokens").upsert(
    {
      seller_id: sellerId,
      access_token: tokenJson.access_token,
      refresh_token: tokenJson.refresh_token,
      scope: tokenJson.scope ?? null,
      expires_at: expiresAt,
      refreshed_at: new Date().toISOString(),
    },
    { onConflict: "seller_id" },
  );
  if (upsertErr) {
    console.error("[meli-oauth-callback] no se pudo guardar el token", upsertErr.message);
    return page(500, "No se pudo guardar", "Mercado Libre autorizo, pero fallo el guardado en la base.");
  }

  // Foto sanitizada de la cuenta (no bloquea la conexión si alguna consulta falla).
  const token = tokenJson.access_token as string;
  const errors: Record<string, number> = {};
  const me = await mlGet("/users/me", token);
  if (!me.ok) errors.users_me = me.status;
  const shipping = await mlGet(`/users/${sellerId}/shipping_preferences`, token);
  if (!shipping.ok) errors.shipping_preferences = shipping.status;
  const listing = await mlGet("/sites/MLA/listing_types", token);
  if (!listing.ok) errors.listing_types = listing.status;

  const { error: snapErr } = await supabase.from("meli_account_snapshot").insert({
    seller_id: sellerId,
    users_me: me.ok ? sanitizeUser(me.data) : null,
    shipping_preferences: shipping.ok ? shipping.data : null,
    listing_types: listing.ok ? listing.data : null,
    errors: Object.keys(errors).length ? errors : null,
  });
  if (snapErr) console.error("[meli-oauth-callback] no se pudo guardar la foto de cuenta", snapErr.message);

  return page(200, "Cuenta conectada", "Mercado Libre quedo vinculado. Ya podes cerrar esta ventana.");
});
