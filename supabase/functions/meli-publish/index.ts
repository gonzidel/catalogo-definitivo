/**
 * Edge Function: meli-publish
 *
 * Publica en Mercado Libre los ítems APROBADOS en public.meli_listings (status = 'pending'). Un ítem = un color
 * x un talle. La función NUNCA publica a partir de parámetros del llamador: el único pedido aceptado es
 * { process_pending: true } y sin una fila aprobada por SQL no hace nada.
 *
 * Por cada ítem: (1) calcula el estado deseado con fn_meli_desired_state (si no corresponde publicar, aborta);
 * (2) arma el pedido; (3) lo valida con POST /items/validate y aborta ante cualquier causa de tipo "error";
 * (4) crea el ítem con POST /items; (5) carga la descripción en texto plano; (6) guarda ml_item_id, título y
 * permalink. Procesa hasta PUBLISH_BATCH (5) ítems por llamada, uno tras otro. No devuelve datos de ML ni tokens.
 *
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. El token sale de meli_oauth_tokens.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildDescription, buildFamilyName, footLengthCm, GENDER_LABEL, parseHeightCm } from "./copy.ts";
import type { Gender } from "./copy.ts";

const ML_API = "https://api.mercadolibre.com";
const PUBLISH_BATCH = 5;
/** Dominio de la guía de talles de ML por categoría (solo las verificadas). Una guía es por dominio. */
// Imagen común de la guía de talles (tabla 35 al 40 y cómo medir el pie), alojada en el bucket público meli-assets.
const SIZE_GUIDE_IMAGE = "https://dtfznewwvsadkorxwzft.supabase.co/storage/v1/object/public/meli-assets/guia-de-talles-fyl.jpg";
const CHART_DOMAIN: Record<string, string> = { MLA416005: "SANDALS_AND_CLOGS", MLA415194: "HEELS_AND_WEDGES", MLA415192: "FLATS" };

/** ML arma el título sumando color y talle al family_name ("... Negro 38 Ar"); el tope del título es 60. */
/** Filas de la tabla de talles con el largo del PIE (si la tabla es de plantilla se resta el ajuste). */
async function footChartRows(sb: any, sizeChartId: string | null): Promise<Array<{ label: string; cm: number }>> {
  if (!sizeChartId) return [];
  const { data: ch } = await sb.from("size_charts").select("measure_type").eq("id", sizeChartId).maybeSingle();
  const { data: st } = await sb.from("meli_settings").select("insole_to_foot_cm").eq("id", true).maybeSingle();
  const offset = Number(st?.insole_to_foot_cm ?? 1.5);
  const { data: rows } = await sb.from("size_chart_rows").select("size_label, measure_cm, position").eq("size_chart_id", sizeChartId).order("position");
  return (rows ?? []).map((r: any) => ({ label: r.size_label, cm: footLengthCm(String(ch?.measure_type ?? "largo_pie"), Number(r.measure_cm), offset) }));
}

function familyMaxLen(color: string | null | undefined): number {
  return Math.max(60 - (String(color ?? "").length + 7), 10);
}

/** Resuelve la guía ML: preferir guide_content_hash (420); fallback size_chart_version (legado). */
async function resolveMeliGrid(
  sb: any,
  opts: {
    sizeChartId: string;
    gender: string;
    brand: string;
    domainId: string;
    select?: string;
  },
): Promise<any | null> {
  const select = opts.select ?? "id, ml_chart_id, ml_rows, size_map, foot_rows, guide_content_hash, size_chart_version";
  const { data: sc } = await sb.from("size_charts")
    .select("version, guide_content_hash, ml_revision")
    .eq("id", opts.sizeChartId).maybeSingle();
  if (sc?.guide_content_hash) {
    const { data } = await sb.from("meli_size_charts").select(select)
      .eq("size_chart_id", opts.sizeChartId).eq("gender", opts.gender).eq("brand", opts.brand)
      .eq("domain_id", opts.domainId).eq("guide_content_hash", sc.guide_content_hash)
      .eq("status", "created").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (data) return data;
  }
  const { data } = await sb.from("meli_size_charts").select(select)
    .eq("size_chart_id", opts.sizeChartId).eq("gender", opts.gender).eq("brand", opts.brand)
    .eq("domain_id", opts.domainId).eq("size_chart_version", sc?.version ?? -1)
    .eq("status", "created").order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}

/** Si hay ítems publicados del producto con otra guía efectiva, no publicar más (bloqueo F-2). */
async function assertGuideCoherent(
  sb: any,
  productId: string,
  currentGuideId: string | null,
  currentHash: string | null,
): Promise<string | null> {
  if (!currentHash && !currentGuideId) return null;
  const { data: variants } = await sb.from("product_variants").select("id").eq("product_id", productId);
  const vids = (variants ?? []).map((v: any) => v.id);
  if (!vids.length) return null;
  const { data: pubs } = await sb.from("meli_listings")
    .select("id, meli_size_chart_id").eq("status", "published").in("variant_id", vids).limit(50);
  const otherIds = [...new Set((pubs ?? []).map((p: any) => p.meli_size_chart_id).filter(Boolean))]
    .filter((id) => id !== currentGuideId);
  if (!otherIds.length) return null;
  const { data: others } = await sb.from("meli_size_charts")
    .select("id, guide_content_hash").in("id", otherIds);
  const clash = (others ?? []).some((o: any) => o.guide_content_hash && currentHash && o.guide_content_hash !== currentHash);
  return clash ? "guia_de_talles_dispar" : null;
}

/** Calcula family_name y descripción de un color (sin red hacia ML). */
async function loadCopy(sb: any, variantId: string): Promise<{ error: string } | { familyName: string; description: string }> {
  const { data: variant } = await sb.from("product_variants").select("id, color, product_id").eq("id", variantId).maybeSingle();
  if (!variant) return { error: "variante_inexistente" };
  const productId = variant.product_id as string;
  const { data: p } = await sb.from("products")
    .select("id, name, category, meli_gender, meli_brand, size_chart_id, capellada_material_id, base_material_id, base_altura_id")
    .eq("id", productId).maybeSingle();
  if (!p || p.category !== "Calzado") return { error: "producto_no_valido" };
  if (!p.meli_gender || !(p.meli_gender in GENDER_LABEL)) return { error: "falta_genero" };

  const ids = [p.capellada_material_id, p.base_material_id, p.base_altura_id].filter(Boolean);
  const { data: feats } = ids.length
    ? await sb.from("product_feature_options").select("id, name").in("id", ids)
    : { data: [] as Array<{ id: string; name: string }> };
  const featName = (id: string | null) => feats?.find((f: any) => f.id === id)?.name ?? null;

  const { data: ptag } = await sb.from("product_tags").select("tag1_id, tag2_id").eq("product_id", productId).limit(1).maybeSingle();
  const tagIds = [ptag?.tag1_id, ptag?.tag2_id].filter(Boolean) as string[];
  const { data: tagRows } = tagIds.length ? await sb.from("tags").select("id, name").in("id", tagIds) : { data: [] as Array<{ id: string; name: string }> };
  const tag1 = tagRows?.find((t: any) => t.id === ptag?.tag1_id)?.name ?? "";
  const tag2 = tagRows?.find((t: any) => t.id === ptag?.tag2_id)?.name ?? null;

  const fam = buildFamilyName({
    tipo: tag1, detalle: tag2, genero: p.meli_gender as Gender, marca: p.meli_brand, modelo: p.name,
    material: featName(p.capellada_material_id), alturaCm: parseHeightCm(featName(p.base_altura_id)),
    maxLen: familyMaxLen(variant.color),
  });
  if (!fam.ok) return { error: `family_name:${fam.error}` };

  // Sin domain_id aquí: loadCopy es genérico; prioriza foot_rows de cualquier guía created del hash/version.
  const { data: sc } = await sb.from("size_charts").select("version, guide_content_hash").eq("id", p.size_chart_id).maybeSingle();
  let g: any = null;
  if (sc?.guide_content_hash) {
    const { data } = await sb.from("meli_size_charts").select("foot_rows")
      .eq("size_chart_id", p.size_chart_id).eq("gender", p.meli_gender).eq("brand", fam.value.brand)
      .eq("guide_content_hash", sc.guide_content_hash).eq("status", "created")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    g = data;
  }
  if (!g) {
    const { data } = await sb.from("meli_size_charts").select("foot_rows")
      .eq("size_chart_id", p.size_chart_id).eq("gender", p.meli_gender).eq("brand", fam.value.brand)
      .eq("size_chart_version", sc?.version ?? -1).eq("status", "created")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    g = data;
  }
  const chartRows = Array.isArray(g?.foot_rows)
    ? (g!.foot_rows as Array<{ label: string; cm: number }>).map((r) => ({ label: String(r.label), cm: Number(r.cm) }))
    : await footChartRows(sb, p.size_chart_id);
  const desc = buildDescription({
    tipo: tag1, detalle: tag2, genero: p.meli_gender as Gender, marca: p.meli_brand, modelo: p.name,
    color: variant.color, capellada: featName(p.capellada_material_id), materialBase: featName(p.base_material_id),
    alturaBase: featName(p.base_altura_id), sizeRows: chartRows, headline: fam.value.familyName,
  });
  if (!desc.ok) return { error: `descripcion:${desc.error}` };
  return { familyName: fam.value.familyName, description: desc.value };
}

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

/** Id de ML de la imagen común de la guía de talles: se sube una sola vez (multipart) y se reutiliza en todos los ítems. */
async function sizeGuidePictureId(sb: any, token: string): Promise<string | null> {
  const { data: cached } = await sb.from("meli_api_probe").select("body").eq("label", "meli_size_guide_picture_id")
    .gte("status", 200).lt("status", 300).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (cached?.body?.id) return String(cached.body.id);
  const img = await fetch(SIZE_GUIDE_IMAGE);
  if (!img.ok) return null;
  const form = new FormData();
  form.append("file", new Blob([await img.arrayBuffer()], { type: "image/jpeg" }), "guia-de-talles-fyl.jpg");
  const up = await fetch(`${ML_API}/pictures/items/upload`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  let body: any = null;
  try { body = await up.json(); } catch { body = null; }
  await sb.from("meli_api_probe").insert({ label: "meli_size_guide_picture_id", request: SIZE_GUIDE_IMAGE, status: up.status, body: body?.id ? { id: body.id } : body });
  return up.ok && body?.id ? String(body.id) : null;
}

/** Id de ML de la foto de DETALLE del color (la genera meli-detail-image en meli-assets/detail/<variante>.jpg): se sube una vez por color y se reutiliza en sus talles. */
async function detailPictureId(sb: any, token: string, variantId: string): Promise<string | null> {
  const { data: cached } = await sb.from("meli_api_probe").select("body").eq("label", "meli_detail_picture_id")
    .eq("request", variantId).gte("status", 200).lt("status", 300).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (cached?.body?.id) return String(cached.body.id);
  const img = await fetch(`${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/meli-assets/detail/${variantId}.jpg`);
  if (!img.ok) return null;
  const form = new FormData();
  form.append("file", new Blob([await img.arrayBuffer()], { type: "image/jpeg" }), "detalle.jpg");
  const up = await fetch(`${ML_API}/pictures/items/upload`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  let body: any = null;
  try { body = await up.json(); } catch { body = null; }
  await sb.from("meli_api_probe").insert({ label: "meli_detail_picture_id", request: variantId, status: up.status, body: body?.id ? { id: body.id } : body });
  return up.ok && body?.id ? String(body.id) : null;
}

serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  let input: any;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "json_invalido" });
  }
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data: tok } = await sb.from("meli_oauth_tokens").select("access_token, expires_at").limit(1).maybeSingle();
  if (!tok) return json(503, { error: "sin_token" });
  if (new Date(tok.expires_at).getTime() < Date.now() + 60_000) return json(503, { error: "token_vencido" });
  const token = tok.access_token as string;

  // Acción de seguridad: PAUSAR un ítem que esta función ya publicó (nunca activar ni cerrar por parámetro).
  if (typeof input?.pause_item === "string") {
    const itemId = input.pause_item;
    if (!/^MLA\d{6,14}$/.test(itemId)) return json(400, { error: "item_invalido" });
    const { data: l } = await sb.from("meli_listings").select("id, status").eq("ml_item_id", itemId).maybeSingle();
    if (!l || l.status !== "published") return json(404, { error: "item_no_registrado" });
    const r = await ml(`/items/${itemId}`, token, "PUT", { status: "paused" });
    await sb.from("meli_api_probe").insert({ label: "meli_item_pause", request: `/items/${itemId}`, status: r.status, body: r.body });
    const ok = r.status >= 200 && r.status < 300;
    if (ok) await sb.from("meli_listings").update({ ml_status: "paused", paused_by_sync: true }).eq("id", l.id);
    return json(200, { ok, status: r.status });
  }
  // Acción: ACTIVAR un ítem registrado que la función pausó, solo si fn_meli_desired_state dice "active".
  if (typeof input?.activate_item === "string") {
    const itemId = input.activate_item;
    if (!/^MLA\d{6,14}$/.test(itemId)) return json(400, { error: "item_invalido" });
    const { data: l } = await sb.from("meli_listings").select("id, status, variant_id, size").eq("ml_item_id", itemId).maybeSingle();
    if (!l || l.status !== "published") return json(404, { error: "item_no_registrado" });
    const { data: dr } = await sb.rpc("fn_meli_desired_state", { p_variant_id: l.variant_id, p_size: l.size });
    const desired = Array.isArray(dr) ? dr[0] : dr;
    if (!desired || desired.status !== "active") return json(409, { error: "no_corresponde_activar", reason: desired?.reason ?? null });
    const r = await ml(`/items/${itemId}`, token, "PUT", { available_quantity: Number(desired.quantity), status: "active" });
    await sb.from("meli_api_probe").insert({ label: "meli_item_activate", request: `/items/${itemId}`, status: r.status, body: r.body });
    const ok = r.status >= 200 && r.status < 300;
    if (ok) await sb.from("meli_listings").update({ ml_status: r.body?.status ?? "active", paused_by_sync: false }).eq("id", l.id);
    return json(200, { ok, status: r.status, ml_status: r.body?.status ?? null, quantity: desired.quantity });
  }
  // Acción: CERRAR (irreversible en ML) un ítem ya registrado y dejar su fila lista para publicarse de nuevo.
  if (typeof input?.close_item === "string") {
    const itemId = input.close_item;
    if (!/^MLA\d{6,14}$/.test(itemId)) return json(400, { error: "item_invalido" });
    const { data: l } = await sb.from("meli_listings").select("id, status").eq("ml_item_id", itemId).maybeSingle();
    if (!l || l.status !== "published") return json(404, { error: "item_no_registrado" });
    const r = await ml(`/items/${itemId}`, token, "PUT", { status: "closed" });
    await sb.from("meli_api_probe").insert({ label: "meli_item_close", request: `/items/${itemId}`, status: r.status, body: r.body });
    const ok = r.status >= 200 && r.status < 300;
    if (ok) {
      await sb.from("meli_listings").update({
        status: input.requeue === true ? "pending" : "closed", ml_item_id: null, ml_user_product_id: null, ml_title: null,
        ml_permalink: null, ml_status: null, ml_response: null, error: null, published_at: null, paused_by_sync: false,
      }).eq("id", l.id);
    }
    return json(200, { ok, status: r.status });
  }
  // Acción: recalcular family_name y descripción de un ítem ya publicado y registrado (p. ej. tras mejorar el formato).
  if (typeof input?.refresh_family_name === "string") {
    const itemId = input.refresh_family_name;
    if (!/^MLA\d{6,14}$/.test(itemId)) return json(400, { error: "item_invalido" });
    const { data: l } = await sb.from("meli_listings").select("id, status, variant_id").eq("ml_item_id", itemId).maybeSingle();
    if (!l || l.status !== "published") return json(404, { error: "item_no_registrado" });
    const c = await loadCopy(sb, l.variant_id);
    if ("error" in c) return json(422, { error: c.error });
    const up = await ml(`/items/${itemId}`, token, "PUT", { family_name: c.familyName });
    await sb.from("meli_api_probe").insert({ label: "meli_item_family_name", request: JSON.stringify({ family_name: c.familyName }), status: up.status, body: up.body });
    const ds = await ml(`/items/${itemId}/description?api_version=2`, token, "PUT", { plain_text: c.description });
    await sb.from("meli_api_probe").insert({ label: "meli_item_description_update", request: `/items/${itemId}/description`, status: ds.status, body: ds.body });
    const got = await ml(`/items/${itemId}`, token);
    if (got.body?.title) {
      await sb.from("meli_listings").update({ ml_title: got.body.title, ml_status: got.body.status ?? null, ml_response: got.body }).eq("id", l.id);
    }
    return json(200, { ok: up.status >= 200 && up.status < 300, family_status: up.status, description_status: ds.status });
  }
  // Acción: asociar la guía de talles que corresponde a la categoría ACTUAL del ítem (ML recategoriza solo y descarta la guía anterior).
  if (typeof input?.attach_grid === "string") {
    const itemId = input.attach_grid;
    if (!/^MLA\d{6,14}$/.test(itemId)) return json(400, { error: "item_invalido" });
    const { data: l } = await sb.from("meli_listings").select("id, status, variant_id, size").eq("ml_item_id", itemId).maybeSingle();
    if (!l || l.status !== "published") return json(404, { error: "item_no_registrado" });
    const got = await ml(`/items/${itemId}`, token);
    const domain = CHART_DOMAIN[String(got.body?.category_id)];
    if (!domain) return json(422, { error: "categoria_sin_dominio_de_guia", category_id: got.body?.category_id ?? null });
    const { data: v } = await sb.from("product_variants").select("product_id").eq("id", l.variant_id).maybeSingle();
    const { data: p } = await sb.from("products").select("size_chart_id, meli_gender").eq("id", v?.product_id).maybeSingle();
    const { data: brandRow } = await sb.from("products").select("meli_brand").eq("id", v?.product_id).maybeSingle();
    const brand = (brandRow?.meli_brand && String(brandRow.meli_brand).trim()) || "FYL";
    const grid = await resolveMeliGrid(sb, {
      sizeChartId: p!.size_chart_id, gender: p!.meli_gender, brand, domainId: domain,
      select: "id, ml_chart_id, ml_rows, guide_content_hash",
    });
    const rowId = (grid?.ml_rows as Record<string, string> | null)?.[l.size];
    if (!grid || !rowId) return json(422, { error: "sin_guia_de_talles_en_meli", domain });
    const attrs = (got.body?.attributes ?? []) as Array<{ id: string; value_name?: string }>;
    const same = attrs.find((a) => a.id === "SIZE_GRID_ID")?.value_name === String(grid.ml_chart_id)
      && attrs.find((a) => a.id === "SIZE_GRID_ROW_ID")?.value_name === rowId;
    if (same) return json(200, { ok: true, unchanged: true });
    const r = await ml(`/items/${itemId}`, token, "PUT", {
      attributes: [
        { id: "SIZE_GRID_ID", value_name: String(grid.ml_chart_id) },
        { id: "SIZE_GRID_ROW_ID", value_name: rowId },
      ],
    });
    await sb.from("meli_api_probe").insert({ label: "meli_item_attach_grid", request: `/items/${itemId}`, status: r.status, body: r.body });
    return json(200, { ok: r.status >= 200 && r.status < 300, status: r.status, error: r.body?.message ?? null });
  }
  // Acción: agregar al final de las fotos de un ítem publicado la imagen de la guía de talles (una sola vez por ítem).
  if (typeof input?.add_size_guide_image === "string") {
    const itemId = input.add_size_guide_image;
    if (!/^MLA\d{6,14}$/.test(itemId)) return json(400, { error: "item_invalido" });
    const { data: l } = await sb.from("meli_listings").select("id, status").eq("ml_item_id", itemId).maybeSingle();
    if (!l || l.status !== "published") return json(404, { error: "item_no_registrado" });
    const { data: done } = await sb.from("meli_api_probe").select("id").eq("label", "meli_item_size_guide_image")
      .eq("request", itemId).gte("status", 200).lt("status", 300).limit(1).maybeSingle();
    if (done) return json(200, { ok: true, unchanged: true });
    const got = await ml(`/items/${itemId}`, token);
    const current = ((got.body?.pictures ?? []) as Array<{ id: string }>).map((p) => ({ id: p.id }));
    if (!current.length) return json(422, { error: "item_sin_fotos" });
    if (current.length >= 12) return json(422, { error: "maximo_de_fotos" });
    const guideId = await sizeGuidePictureId(sb, token);
    if (!guideId) return json(502, { error: "no_se_pudo_subir_la_imagen_de_guia" });
    const r = await ml(`/items/${itemId}`, token, "PUT", { pictures: [...current, { id: guideId }] });
    await sb.from("meli_api_probe").insert({ label: "meli_item_size_guide_image", request: itemId, status: r.status, body: r.body?.message ? { message: r.body.message } : null });
    return json(200, { ok: r.status >= 200 && r.status < 300, status: r.status, error: r.body?.message ?? null });
  }
  // Acción: agregar al final de las fotos de un ítem la foto de DETALLE de su color (generada por meli-detail-image), una sola vez.
  if (typeof input?.add_detail_image === "string") {
    const itemId = input.add_detail_image;
    if (!/^MLA\d{6,14}$/.test(itemId)) return json(400, { error: "item_invalido" });
    const { data: l } = await sb.from("meli_listings").select("id, status, variant_id").eq("ml_item_id", itemId).maybeSingle();
    if (!l || l.status !== "published") return json(404, { error: "item_no_registrado" });
    const { data: done } = await sb.from("meli_api_probe").select("id").eq("label", "meli_item_detail_image")
      .eq("request", itemId).gte("status", 200).lt("status", 300).limit(1).maybeSingle();
    if (done) return json(200, { ok: true, unchanged: true });
    const pictureId = await detailPictureId(sb, token, String(l.variant_id));
    if (!pictureId) return json(404, { error: "sin_foto_de_detalle" });
    const got = await ml(`/items/${itemId}`, token);
    const current = ((got.body?.pictures ?? []) as Array<{ id: string }>).map((p) => ({ id: p.id }));
    if (!current.length) return json(422, { error: "item_sin_fotos" });
    if (current.length >= 12) return json(422, { error: "maximo_de_fotos" });
    const r = await ml(`/items/${itemId}`, token, "PUT", { pictures: [...current, { id: pictureId }] });
    await sb.from("meli_api_probe").insert({ label: "meli_item_detail_image", request: itemId, status: r.status, body: r.body?.message ? { message: r.body.message } : null });
    return json(200, { ok: r.status >= 200 && r.status < 300, status: r.status, error: r.body?.message ?? null });
  }
  // Acción: dejar en un ítem registrado solo sus primeras N fotos (quita la imagen de guía si no se pudo procesar).
  if (typeof input?.keep_first_pictures === "string") {
    const itemId = input.keep_first_pictures;
    const keep = Number(input.keep);
    if (!/^MLA\d{6,14}$/.test(itemId) || !Number.isInteger(keep) || keep < 1 || keep > 12) return json(400, { error: "parametros_invalidos" });
    const { data: l } = await sb.from("meli_listings").select("id, status").eq("ml_item_id", itemId).maybeSingle();
    if (!l || l.status !== "published") return json(404, { error: "item_no_registrado" });
    const got = await ml(`/items/${itemId}`, token);
    const current = ((got.body?.pictures ?? []) as Array<{ id: string }>).slice(0, keep).map((p) => ({ id: p.id }));
    if (!current.length) return json(422, { error: "item_sin_fotos" });
    const r = await ml(`/items/${itemId}`, token, "PUT", { pictures: current });
    await sb.from("meli_api_probe").insert({ label: "meli_item_keep_pictures", request: itemId, status: r.status, body: r.body?.message ? { message: r.body.message } : null });
    return json(200, { ok: r.status >= 200 && r.status < 300, status: r.status, error: r.body?.message ?? null });
  }
  if (input?.process_pending !== true) return json(400, { error: "accion_no_permitida" });

  const { data: pending } = await sb.from("meli_listings").select("*").eq("status", "pending").is("error", null).limit(PUBLISH_BATCH);
  const results: Array<Record<string, unknown>> = [];

  for (const row of pending ?? []) {
    // Reclamar la fila: evita publicar dos veces si la función se invoca en paralelo.
    const { data: claimed } = await sb.from("meli_listings").update({ error: "procesando" })
      .eq("id", row.id).eq("status", "pending").is("error", null).select("id");
    if (!claimed?.length) continue;

    const fail = async (msg: string, resp: unknown = null) => {
      await sb.from("meli_listings").update({ status: "error", error: msg.slice(0, 1500), ml_response: resp }).eq("id", row.id);
      results.push({ id: row.id, status: "error", error: msg.slice(0, 300) });
    };

    const { data: variant } = await sb.from("product_variants").select("id, color, product_id").eq("id", row.variant_id).maybeSingle();
    if (!variant) { await fail("variante_inexistente"); continue; }
    const productId = variant.product_id as string;

    const { data: p } = await sb.from("products")
      .select("id, name, category, weight_kg, width_cm, height_cm, length_cm, meli_gender, meli_brand, size_chart_id, capellada_material_id, base_material_id, base_altura_id")
      .eq("id", productId).maybeSingle();
    if (!p || p.category !== "Calzado") { await fail("producto_no_valido"); continue; }
    if (!p.meli_gender || !(p.meli_gender in GENDER_LABEL)) { await fail("falta_genero"); continue; }

    const { data: reqs } = await sb.rpc("fn_product_meli_missing", { p_product_id: productId });
    if (Array.isArray(reqs) && reqs.length) { await fail(`requisitos_incompletos:${reqs.join(",")}`); continue; }

    const { data: desiredRows } = await sb.rpc("fn_meli_desired_state", { p_variant_id: row.variant_id, p_size: row.size });
    const desired = Array.isArray(desiredRows) ? desiredRows[0] : desiredRows;
    if (!desired || desired.status !== "active") { await fail(`no_corresponde_publicar:${desired?.reason ?? "desconocido"}`); continue; }

    const { data: cat } = await sb.rpc("fn_meli_category_for", { p_product_id: productId });
    const mapping = Array.isArray(cat) ? cat[0] : cat;
    if (!mapping) { await fail("sin_categoria_meli"); continue; }

    const { data: sizeRow } = await sb.from("variant_sizes").select("size, sku").eq("variant_id", row.variant_id).eq("size", row.size).maybeSingle();
    if (!sizeRow || sizeRow.sku !== row.sku) { await fail("sku_no_coincide"); continue; }

    const ids = [p.capellada_material_id, p.base_material_id, p.base_altura_id].filter(Boolean);
    const { data: feats } = ids.length
      ? await sb.from("product_feature_options").select("id, name").in("id", ids)
      : { data: [] as Array<{ id: string; name: string }> };
    const featName = (id: string | null) => feats?.find((f) => f.id === id)?.name ?? null;

    const { data: ptag } = await sb.from("product_tags").select("tag1_id, tag2_id").eq("product_id", productId).limit(1).maybeSingle();
    const tagIds = [ptag?.tag1_id, ptag?.tag2_id].filter(Boolean) as string[];
    const { data: tagRows } = tagIds.length ? await sb.from("tags").select("id, name").in("id", tagIds) : { data: [] as Array<{ id: string; name: string }> };
    const tag1 = tagRows?.find((t) => t.id === ptag?.tag1_id)?.name ?? "";
    const tag2 = tagRows?.find((t) => t.id === ptag?.tag2_id)?.name ?? null;

    const fam = buildFamilyName({
      tipo: tag1, detalle: tag2, genero: p.meli_gender as Gender, marca: p.meli_brand, modelo: p.name,
      material: featName(p.capellada_material_id), alturaCm: parseHeightCm(featName(p.base_altura_id)),
      maxLen: familyMaxLen(variant.color),
    });
    if (!fam.ok) { await fail(`family_name:${fam.error}`); continue; }

    const chartDomain = CHART_DOMAIN[mapping.ml_category_id as string];
    if (!chartDomain) { await fail("sin_dominio_de_guia_para_la_categoria"); continue; }
    const grid = await resolveMeliGrid(sb, {
      sizeChartId: p.size_chart_id, gender: p.meli_gender, brand: fam.value.brand, domainId: chartDomain,
    });
    const gridRowId = grid?.ml_rows ? (grid.ml_rows as Record<string, string>)[row.size] : null;
    if (!grid || !gridRowId) { await fail("sin_guia_de_talles_en_meli"); continue; }
    const dispar = await assertGuideCoherent(sb, p.id, grid.id ?? null, grid.guide_content_hash ?? null);
    if (dispar) {
      await sb.from("meli_onboard_issues").upsert({
        product_id: p.id, kind: dispar, detail: "La guía actual difiere de la de ítems ya publicados",
        last_seen_at: new Date().toISOString(), resolved_at: null,
      }, { onConflict: "product_id,kind" });
      await fail(dispar);
      continue;
    }
    // Talle de ML = el del pie calculado (puede diferir del marcado en el calzado); el stock sigue siendo el del talle marcado.
    const mlSize = (grid.size_map as Record<string, number> | null)?.[row.size] ?? Number(row.size);
    const chartRows = Array.isArray(grid.foot_rows)
      ? (grid.foot_rows as Array<{ label: string; cm: number }>).map((r) => ({ label: String(r.label), cm: Number(r.cm) }))
      : await footChartRows(sb, p.size_chart_id);
    const desc = buildDescription({
      tipo: tag1, detalle: tag2, genero: p.meli_gender as Gender, marca: p.meli_brand, modelo: p.name,
      color: variant.color, capellada: featName(p.capellada_material_id), materialBase: featName(p.base_material_id),
      alturaBase: featName(p.base_altura_id), sizeRows: chartRows, headline: fam.value.familyName,
    });
    if (!desc.ok) { await fail(`descripcion:${desc.error}`); continue; }

    const { data: pics } = await sb.from("variant_images").select("secure_url, url, position").eq("variant_id", row.variant_id).order("position");
    const pictures = (pics ?? []).map((x) => ({ source: x.secure_url || x.url })).filter((x) => x.source);
    if (!pictures.length) { await fail("sin_fotos"); continue; }
    const detailId = await detailPictureId(sb, token, row.variant_id as string);
    if (detailId) pictures.push({ id: detailId } as unknown as { source: string });
    const guideId = await sizeGuidePictureId(sb, token);
    if (guideId) pictures.push({ id: guideId } as unknown as { source: string });

    const attrs: Array<Record<string, unknown>> = [
      { id: "BRAND", value_name: fam.value.brand },
      { id: "MODEL", value_name: p.name },
      { id: "GENDER", value_name: GENDER_LABEL[p.meli_gender as Gender] },
      { id: "COLOR", value_name: variant.color },
      { id: "SIZE", value_name: `${mlSize} AR` },
      { id: "SELLER_SKU", value_name: row.sku },
      { id: "SIZE_GRID_ID", value_name: String(grid.ml_chart_id) },
      { id: "SIZE_GRID_ROW_ID", value_name: gridRowId },
      { id: "EMPTY_GTIN_REASON", value_id: "17055160" },
      { id: "SELLER_PACKAGE_HEIGHT", value_name: `${Number(p.height_cm)} cm` },
      { id: "SELLER_PACKAGE_WIDTH", value_name: `${Number(p.width_cm)} cm` },
      { id: "SELLER_PACKAGE_LENGTH", value_name: `${Number(p.length_cm)} cm` },
      { id: "SELLER_PACKAGE_WEIGHT", value_name: `${Math.round(Number(p.weight_kg) * 1000)} g` },
    ];
    if (mapping.footwear_type) attrs.push({ id: "FOOTWEAR_TYPE", value_name: mapping.footwear_type });
    const alturaTxt = featName(p.base_altura_id);
    if (alturaTxt) attrs.push({ id: "HEEL_HEIGHT", value_name: alturaTxt.replace(/(\d)\s*cm/i, "$1 cm") });

    const payload = {
      family_name: fam.value.familyName,
      category_id: mapping.ml_category_id,
      price: Number(row.price),
      currency_id: "ARS",
      available_quantity: Number(desired.quantity),
      buying_mode: "buy_it_now",
      listing_type_id: "gold_pro",
      condition: "new",
      seller_custom_field: row.sku,
      shipping: { mode: "me2", local_pick_up: false, free_shipping: true },
      pictures,
      attributes: attrs,
    };

    // (3) Validación oficial: cualquier causa de tipo "error" detiene la publicación.
    const val = await ml("/items/validate", token, "POST", payload);
    const blocking = (val.body?.cause ?? []).filter((c: any) => c?.type === "error");
    if (blocking.length) {
      await sb.from("meli_api_probe").insert({ label: "meli_item_validate_before_publish", request: JSON.stringify(payload), status: val.status, body: val.body });
      await fail(`validacion:${JSON.stringify(blocking).slice(0, 900)}`, val.body);
      continue;
    }

    // (4) Crear el ítem.
    const created = await ml("/items", token, "POST", payload);
    await sb.from("meli_api_probe").insert({ label: "meli_item_create", request: JSON.stringify(payload), status: created.status, body: created.body });
    if (created.status < 200 || created.status >= 300 || !created.body?.id) {
      await fail(`creacion_${created.status}`, created.body);
      continue;
    }
    const itemId = String(created.body.id);

    // (5) Descripción en texto plano.
    const d = await ml(`/items/${itemId}/description`, token, "POST", { plain_text: desc.value });
    await sb.from("meli_api_probe").insert({ label: "meli_item_description", request: `/items/${itemId}/description`, status: d.status, body: d.body });

    // (6) Registrar.
    await sb.from("meli_listings").update({
      status: "published",
      ml_item_id: itemId,
      ml_user_product_id: created.body.user_product_id ?? null,
      ml_title: created.body.title ?? null,
      ml_permalink: created.body.permalink ?? null,
      ml_status: created.body.status ?? null,
      ml_response: created.body,
      meli_size_chart_id: grid.id ?? null,
      error: d.status >= 200 && d.status < 300 ? null : `descripcion_${d.status}`,
      published_at: new Date().toISOString(),
    }).eq("id", row.id);
    results.push({ id: row.id, status: "published", ml_item_id: itemId, description_status: d.status });
  }

  return json(200, { ok: true, processed: results.length, results });
});
