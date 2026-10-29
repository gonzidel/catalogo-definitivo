/**
 * Edge Function: meli-detail-image
 *
 * Genera la foto de DETALLE para Mercado Libre: un recorte cuadrado y ampliado de una foto REAL del color
 * (hebilla, tiras, tachas, suela). La IA (OpenAI con visión) solo elige la zona a ampliar; la imagen sale de
 * los píxeles de la foto original, nunca se genera ni se modifica el calzado.
 *
 * Acciones (JSON por POST):
 *   { models: true }                                   -> lista los modelos gpt-* disponibles (solo nombres).
 *   { variant_ids: [uuid, ...], model?: string,        -> hasta 4 variantes publicadas en ML.
 *     mode: "preview" | "final" }                         preview: guarda en meli-assets/previews/<modelo>/<variante>.jpg
 *                                                         final:   guarda en meli-assets/detail/<variante>.jpg
 *
 * Seguridad: solo trabaja con variantes de productos habilitados para ML (meli_enabled); tope de 80 análisis por hora;
 * el modelo solo puede ser un nombre gpt-*. Secrets: OPENAI_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";

const OPENAI_KEY = Deno.env.get("OPENAI_API_KEY");
const DEFAULT_MODEL = "gpt-4o-mini";
const MODEL_RE = /^gpt-[a-z0-9.\-]{1,30}$/;
const MAX_VARIANTS = 4;
const HOURLY_CAP = 80;
const OUT_SIZE = 1200;
const BUCKET = "meli-assets";

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const PROMPT =
  "Sos editor de fotos de una tienda online de calzado. Te paso 1 o 2 fotos del mismo calzado. " +
  "Elegí UNA zona cuadrada de UNA de las fotos que, ampliada, muestre mejor un detalle de construcción del calzado " +
  "(hebilla, tiras, costuras, tachas o apliques, plataforma o suela). La zona debe centrarse en el calzado, no en la piel, " +
  "la ropa ni el fondo, y no debe cortar el detalle por la mitad. " +
  'Respondé SOLO un JSON: {"imagen": 1 o 2, "cx": 0..1, "cy": 0..1, "lado": 0.5..0.85, "detalle": "qué se ve, en pocas palabras"}. ' +
  "cx y cy son el centro de la zona como fracción del ancho y del alto; lado es el lado del cuadrado como fracción del lado MENOR de la foto.";

async function askModel(model: string, urls: string[]) {
  const content: Array<Record<string, unknown>> = [{ type: "text", text: PROMPT }];
  urls.forEach((u, i) => {
    content.push({ type: "text", text: `Foto ${i + 1}:` });
    content.push({ type: "image_url", image_url: { url: u, detail: "high" } });
  });
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${OPENAI_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content }],
      response_format: { type: "json_object" },
      max_completion_tokens: 4000,
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`openai_${res.status}:${text.slice(0, 200)}`);
  const data = JSON.parse(text);
  return JSON.parse(data.choices?.[0]?.message?.content ?? "{}");
}

const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));

serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!OPENAI_KEY) return json(503, { error: "sin_clave_de_openai" });
  let input: any;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "json_invalido" });
  }

  if (input?.models === true) {
    const res = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${OPENAI_KEY}` } });
    if (!res.ok) return json(502, { error: `openai_${res.status}` });
    const data = await res.json();
    const names = (data.data ?? []).map((m: any) => String(m.id)).filter((id: string) => id.startsWith("gpt-")).sort();
    return json(200, { models: names });
  }

  const ids: string[] = Array.isArray(input?.variant_ids) ? input.variant_ids.map(String) : [];
  const model = String(input?.model ?? DEFAULT_MODEL);
  const mode = input?.mode === "final" ? "final" : "preview";
  if (!ids.length || ids.length > MAX_VARIANTS || ids.some((x) => !/^[0-9a-f-]{36}$/.test(x))) return json(400, { error: "variant_ids_invalidos" });
  if (!MODEL_RE.test(model)) return json(400, { error: "modelo_invalido" });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await sb.from("meli_api_probe").select("id", { count: "exact", head: true }).eq("label", "meli_detail_image").gte("created_at", since);
  if ((count ?? 0) + ids.length > HOURLY_CAP) return json(429, { error: "limite_por_hora" });

  const results: Array<Record<string, unknown>> = [];
  for (const variantId of ids) {
    const fail = (error: string) => results.push({ variant_id: variantId, ok: false, error });
    const { data: pv } = await sb.from("product_variants").select("product_id").eq("id", variantId).maybeSingle();
    const { data: prod } = await sb.from("products").select("meli_enabled").eq("id", pv?.product_id).maybeSingle();
    if (!prod?.meli_enabled) { fail("producto_no_habilitado_para_ml"); continue; }
    const { data: pics } = await sb.from("variant_images").select("secure_url, url, position").eq("variant_id", variantId).order("position").limit(2);
    const urls = (pics ?? []).map((p: any) => p.secure_url || p.url).filter(Boolean) as string[];
    if (!urls.length) { fail("sin_fotos"); continue; }

    let pick: any;
    try {
      pick = await askModel(model, urls);
    } catch (e) { fail(String(e).slice(0, 240)); continue; }
    await sb.from("meli_api_probe").insert({ label: "meli_detail_image", request: `${model}:${variantId}`, status: 200, body: pick });

    const idx = clamp(Math.round(Number(pick.imagen) || 1), 1, urls.length) - 1;
    let cx = Number(pick.cx), cy = Number(pick.cy), lado = Number(pick.lado);
    let fallback = false;
    if (![cx, cy, lado].every(Number.isFinite)) { cx = 0.5; cy = 0.6; lado = 0.6; fallback = true; }
    lado = clamp(lado, 0.5, 0.85);

    try {
      const src = await fetch(urls[idx]);
      if (!src.ok) { fail(`foto_${src.status}`); continue; }
      const img = await Image.decode(new Uint8Array(await src.arrayBuffer()));
      const side = Math.round(lado * Math.min(img.width, img.height));
      const left = clamp(Math.round(cx * img.width - side / 2), 0, img.width - side);
      const top = clamp(Math.round(cy * img.height - side / 2), 0, img.height - side);
      const out = img.crop(left, top, side, side).resize(OUT_SIZE, OUT_SIZE);
      const bytes = await out.encodeJPEG(90);
      const path = mode === "final" ? `detail/${variantId}.jpg` : `previews/${model}/${variantId}.jpg`;
      const up = await sb.storage.from(BUCKET).upload(path, bytes, { contentType: "image/jpeg", upsert: true });
      if (up.error) { fail(`storage:${up.error.message}`.slice(0, 200)); continue; }
      const { data: pu } = sb.storage.from(BUCKET).getPublicUrl(path);
      results.push({
        variant_id: variantId, ok: true, model, fallback, foto: idx + 1, detalle: String(pick.detalle ?? "").slice(0, 120),
        crop: { left, top, side, de: `${img.width}x${img.height}` }, url: pu.publicUrl,
      });
    } catch (e) { fail(`imagen:${String(e).slice(0, 200)}`); }
  }
  return json(200, { ok: true, results });
});
