/**
 * Edge Function: meli-validate
 *
 * Arma el pedido de creación de UN ítem (un color y un talle) de un producto de Calzado y se lo manda al
 * validador oficial de Mercado Libre, POST /items/validate. El validador NO crea ni publica nada: solo
 * devuelve los errores y advertencias. La respuesta cruda se guarda en public.meli_api_probe
 * (label = items_validate) junto con el pedido enviado; no se devuelve nada de ML al llamador.
 *
 * Entrada: POST { product_id: uuid, price: number, size?: string, variant_id?: uuid }
 * Límite: 40 validaciones por hora. Entradas validadas de forma estricta.
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (automáticos). El token sale de meli_oauth_tokens.
 *
 * Es una herramienta de calibración: los valores de IVA / impuesto interno NO se envían todavía (decisión
 * fiscal pendiente) y el GTIN va como "sin código registrado" solo para ver qué exige ML.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildDescription, buildFamilyName, GENDER_LABEL } from "../meli-publish/copy.ts";
import type { Gender } from "../meli-publish/copy.ts";

const ML_API = "https://api.mercadolibre.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PER_HOUR = 40;
/** Dominio de la guía de talles de ML por categoría (solo las verificadas). Una guía es por dominio. */
const CHART_DOMAIN: Record<string, string> = { MLA416005: "SANDALS_AND_CLOGS", MLA415194: "HEELS_AND_WEDGES", MLA415192: "FLATS" };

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
  const price = Number(input?.price);
  const sizeWanted = input?.size == null ? null : String(input.size).slice(0, 12);
  const variantWanted = input?.variant_id == null ? null : String(input.variant_id);
  if (!UUID_RE.test(productId)) return json(400, { error: "product_id_invalido" });
  if (variantWanted && !UUID_RE.test(variantWanted)) return json(400, { error: "variant_id_invalido" });
  if (!Number.isFinite(price) || price < 1000 || price > 5_000_000) return json(400, { error: "price_invalido" });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await sb.from("meli_api_probe").select("id", { count: "exact", head: true })
    .eq("label", "items_validate").gte("created_at", since);
  if ((count ?? 0) >= MAX_PER_HOUR) return json(429, { error: "limite_por_hora" });

  const { data: p } = await sb.from("products")
    .select("id, name, category, weight_kg, width_cm, height_cm, length_cm, meli_gender, meli_brand, size_chart_id, capellada_material_id, base_material_id, base_altura_id")
    .eq("id", productId).maybeSingle();
  if (!p) return json(404, { error: "producto_no_encontrado" });
  if (p.category !== "Calzado") return json(422, { error: "solo_calzado" });
  if (!p.meli_gender || !(p.meli_gender in GENDER_LABEL)) return json(422, { error: "falta_genero" });

  const { data: cat } = await sb.rpc("fn_meli_category_for", { p_product_id: productId });
  const baseMapping = Array.isArray(cat) ? cat[0] : cat;
  if (!baseMapping) return json(422, { error: "sin_categoria_meli" });
  // Calibración: se puede probar el producto en otra categoría conocida (solo valida, no publica).
  const overrideCat = input?.category_id == null ? null : String(input.category_id);
  if (overrideCat && !(overrideCat in CHART_DOMAIN)) return json(400, { error: "category_id_no_permitido" });
  const overrideFt = input?.footwear_type == null ? null : String(input.footwear_type).slice(0, 40);
  const mapping = overrideCat
    ? { ...baseMapping, ml_category_id: overrideCat, footwear_type: overrideFt ?? baseMapping.footwear_type }
    : baseMapping;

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

  const { data: variants } = await sb.from("product_variants").select("id, color, sku").eq("product_id", productId).order("color");
  const variant = (variants ?? []).find((v) => !variantWanted || v.id === variantWanted);
  if (!variant) return json(404, { error: "variante_no_encontrada" });
  const { data: sizes } = await sb.from("variant_sizes").select("size, sku, stock_qty").eq("variant_id", variant.id).order("size");
  const sizeRow = (sizes ?? []).find((s) => !sizeWanted || s.size === sizeWanted);
  if (!sizeRow || !sizeRow.sku) return json(422, { error: "talle_sin_sku" });
  const { data: pics } = await sb.from("variant_images").select("secure_url, url, position").eq("variant_id", variant.id).order("position");

  const fam = buildFamilyName({ tipo: tag1, detalle: tag2, genero: p.meli_gender as Gender, marca: p.meli_brand, modelo: p.name });
  if (!fam.ok) return json(422, { error: fam.error });

  let chartRows: Array<{ label: string; cm: number }> = [];
  if (p.size_chart_id) {
    const { data: rows } = await sb.from("size_chart_rows").select("size_label, measure_cm, position").eq("size_chart_id", p.size_chart_id).order("position");
    chartRows = (rows ?? []).map((r) => ({ label: r.size_label, cm: Number(r.measure_cm) }));
  }
  const desc = buildDescription({
    tipo: tag1, detalle: tag2, genero: p.meli_gender as Gender, marca: p.meli_brand, modelo: p.name,
    color: variant.color, capellada: featName(p.capellada_material_id), materialBase: featName(p.base_material_id),
    alturaBase: featName(p.base_altura_id), sizeRows: chartRows,
  });
  if (!desc.ok) return json(422, { error: desc.error });

  // Guía: con hash SOLO esa identidad; sin hash, version exacta (nunca "la más reciente").
  const brandForGrid = fam.value.brand;
  const domain = CHART_DOMAIN[mapping.ml_category_id as string] ?? "SANDALS_AND_CLOGS";
  const { data: sc } = await sb.from("size_charts").select("version, guide_content_hash").eq("id", p.size_chart_id).maybeSingle();
  let grid: any = null;
  if (sc?.guide_content_hash) {
    const { data } = await sb.from("meli_size_charts")
      .select("ml_chart_id, ml_rows, size_map").eq("size_chart_id", p.size_chart_id).eq("gender", p.meli_gender)
      .eq("brand", brandForGrid).eq("domain_id", domain).eq("guide_content_hash", sc.guide_content_hash)
      .eq("status", "created").order("created_at", { ascending: false }).limit(1).maybeSingle();
    grid = data;
  } else {
    const { data } = await sb.from("meli_size_charts")
      .select("ml_chart_id, ml_rows, size_map").eq("size_chart_id", p.size_chart_id).eq("gender", p.meli_gender)
      .eq("brand", brandForGrid).eq("domain_id", domain)
      .eq("size_chart_version", sc?.version ?? -1)
      .eq("status", "created").order("created_at", { ascending: false }).limit(1).maybeSingle();
    grid = data;
  }
  const gridRowId = grid?.ml_rows ? (grid.ml_rows as Record<string, string>)[sizeRow.size] : null;
  if (!grid || !gridRowId) return json(422, { error: "sin_guia_de_talles_en_meli" });
  // Alineado a meli-publish: SIZE = talle ML del size_map (no el marcado), si existe.
  const mlSize = (grid.size_map as Record<string, number> | null)?.[sizeRow.size] ?? Number(sizeRow.size);

  const attrs: Array<Record<string, unknown>> = [
    { id: "BRAND", value_name: fam.value.brand },
    { id: "MODEL", value_name: p.name },
    { id: "GENDER", value_name: GENDER_LABEL[p.meli_gender as Gender] },
    { id: "COLOR", value_name: variant.color },
    { id: "SIZE", value_name: `${mlSize} AR` },
    { id: "SELLER_SKU", value_name: sizeRow.sku },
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
    price,
    currency_id: "ARS",
    available_quantity: 1, // solo para validar: el stock real se define con las reglas de FyL (pendiente)
    buying_mode: "buy_it_now",
    listing_type_id: "gold_pro",
    condition: "new",
    shipping: { mode: "me2", local_pick_up: false, free_shipping: true },
    pictures: (pics ?? []).map((x) => ({ source: x.secure_url || x.url })).filter((x) => x.source),
    attributes: attrs,
  };

  const { data: tok } = await sb.from("meli_oauth_tokens").select("access_token, expires_at").limit(1).maybeSingle();
  if (!tok) return json(503, { error: "sin_token" });
  if (new Date(tok.expires_at).getTime() < Date.now() + 60_000) return json(503, { error: "token_vencido" });

  const res = await fetch(`${ML_API}/items/validate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tok.access_token}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const { error: insErr } = await sb.from("meli_api_probe").insert({
    product_id: productId,
    label: "items_validate",
    request: JSON.stringify({ payload, description: desc.value }),
    status: res.status,
    body,
  });
  if (insErr) return json(500, { error: "guardado_fallido" });
  return json(200, { ok: true, status: res.status });
});
