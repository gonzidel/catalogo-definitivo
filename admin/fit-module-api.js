// admin/fit-module-api.js — RPC del módulo talles/calces + catálogo local solo para cálculo.
// Supabase es la única fuente de verdad para análisis guardados. Sin localStorage operativo.
import { supabase } from "../scripts/supabase-client.js?v=m260607";
import {
  DEFAULT_CONSISTENCY_TOL_CM,
  DEFAULT_PROFILES,
  DEFAULT_PROGRESSION_CM,
  FEMALE_SHOE_SEED,
  FEMALE_SHOE_SEED_OPEN,
} from "./fit-analyzer-engine.js?v=m260607";

function localFamilies() {
  return [
    { id: "local-fem", code: "femenino", name: "Calzado femenino", analyzer_enabled: true, sort_order: 10 },
    { id: "local-masc", code: "masculino", name: "Calzado masculino", analyzer_enabled: true, sort_order: 20 },
    { id: "local-inf", code: "infantil", name: "Calzado infantil", analyzer_enabled: true, sort_order: 30 },
    { id: "local-bebe", code: "bebe", name: "Calzado de bebés", analyzer_enabled: true, sort_order: 40 },
    { id: "local-app", code: "apparel", name: "Indumentaria", analyzer_enabled: false, sort_order: 90 },
  ];
}

function localMethods() {
  return [
    {
      id: "local-plantilla",
      code: "plantilla_interna",
      name: "Base útil (cerrado / abierto)",
      status: "provisional",
      sort_order: 10,
      instructions:
        "Cerrado: longitud interna útil (talón → punta por dentro), en cm. Abierto: superficie útil de apoyo, en cm. No midas el pie del cliente para clasificar el calzado. Compatible con referencias V2.2.",
    },
    {
      id: "local-horma",
      code: "largo_horma_fisica",
      name: "Largo exterior del calzado",
      status: "provisional",
      sort_order: 20,
      instructions:
        "Medí el largo externo de la suela/horma de talón a punta, en cm. Método distinto: no se compara automáticamente con las referencias V2.2 de base útil.",
    },
  ];
}

function localCatalog() {
  const families = localFamilies();
  const methods = localMethods();
  const fem = families.find((f) => f.code === "femenino");
  const method = methods.find((m) => m.code === "plantilla_interna");
  const shoeRows = FEMALE_SHOE_SEED.map((r, i) => ({
    position: i + 1,
    size_label: r.size_label,
    measure_cm: r.measure_cm,
    origin: r.origin,
    is_double: false,
  }));
  const shoeRowsOpen = FEMALE_SHOE_SEED_OPEN.map((r, i) => ({
    position: i + 1,
    size_label: r.size_label,
    measure_cm: r.measure_cm,
    origin: r.origin,
    is_double: false,
  }));
  const footRows = Object.entries({
    33: 20.7, 34: 21.3, 35: 22.0, 36: 22.7, 37: 23.3, 38: 24.0, 39: 24.7, 40: 25.3, 41: 26.0, 42: 26.7,
  }).map(([size_label, measure_cm], i) => ({
    position: i + 1,
    size_label: String(size_label),
    measure_cm,
    origin: "calculado",
    is_double: false,
  }));
  return {
    source: "local_seed",
    persistence_enabled: false,
    families,
    methods,
    reference_sets: [
      {
        id: "local-shoe-cerrado",
        family_id: fem.id,
        family_code: "femenino",
        kind: "shoe",
        method_id: method.id,
        method_code: "plantilla_interna",
        shoe_type: "cerrado",
        status: "provisional",
        version: 3,
        name: "Femenino cerrado — base útil V2.2 (pie C + 1,0)",
        notes: "FYL V2.2: centro calculado 37=24,3 cm (pie C + 1,0); clasificador racional en mm. No es medición física registrada.",
        rows: shoeRows,
      },
      {
        id: "local-shoe-abierto",
        family_id: fem.id,
        family_code: "femenino",
        kind: "shoe",
        method_id: method.id,
        method_code: "plantilla_interna",
        shoe_type: "abierto",
        status: "provisional",
        version: 3,
        name: "Femenino abierto — base útil V2.2 (pie C + 1,4)",
        notes: "FYL V2.2: centro calculado 37=24,7 cm (pie C + 1,4); clasificador racional en mm. No es medición física registrada.",
        rows: shoeRowsOpen,
      },
      {
        id: "local-foot",
        family_id: fem.id,
        family_code: "femenino",
        kind: "foot",
        method_id: null,
        method_code: null,
        shoe_type: null,
        status: "provisional",
        version: 3,
        name: "Referencia orientativa FYL de largo de pie femenino",
        notes: "Perfil C (calce normal; conserva talles de fábrica). Pie 35=22,0; paso 2/3. No llamar «Tabla A» (A es muy chico, −2). Independiente de foot_size_standard (ML).",
        rows: footRows,
      },
    ],
    rule_sets: [
      {
        id: "local-rules",
        family_id: fem.id,
        family_code: "femenino",
        code: "default_bands",
        name: "Bandas A–D FYL V2.2 (femenino)",
        status: "active",
        version: 3,
        consistency_tol_cm: DEFAULT_CONSISTENCY_TOL_CM,
        progression_cm: DEFAULT_PROGRESSION_CM,
        notes: "V2.2: bandas [min,max) vs C desde PROFILE_DEV_BANDS_CM; clasificador operativo en mm. Shifts A−2 B−1 C0 D+1 orientativos (no renumeran).",
        profiles: DEFAULT_PROFILES.map((p) => ({
          code: p.code,
          label: p.label,
          table_name: p.table_name,
          classification: p.classification,
          dev_min_cm: p.dev_min_cm,
          dev_max_cm: p.dev_max_cm,
          min_inclusive: p.min_inclusive,
          max_inclusive: p.max_inclusive,
          interval_label: p.interval_label,
          suggested_shift: p.suggested_shift,
        })),
      },
    ],
  };
}

export async function loadFitCatalog() {
  try {
    const { data, error } = await supabase.rpc("rpc_admin_fit_catalog");
    if (error) throw error;
    return { ...data, source: "rpc", persistence_enabled: true };
  } catch (error) {
    console.warn("[fit-module] catálogo RPC no disponible; semilla local solo para cálculo:", error?.message || error);
    return localCatalog();
  }
}

export function buildEngineCatalog(catalog, { familyCode, shoeType, methodCode }) {
  const shoeSet = (catalog.reference_sets || []).find(
    (s) =>
      s.kind === "shoe" &&
      s.family_code === familyCode &&
      s.shoe_type === shoeType &&
      s.method_code === methodCode
  );
  const sameFamilyShoeAnyMethod = (catalog.reference_sets || []).find(
    (s) => s.kind === "shoe" && s.family_code === familyCode && s.shoe_type === shoeType
  );
  const methodCompatible = !!shoeSet || !sameFamilyShoeAnyMethod;
  // Si hay refs de la familia/tipo pero de otro método → incompatible (no comparar).
  const incompatible =
    !shoeSet && !!sameFamilyShoeAnyMethod && sameFamilyShoeAnyMethod.method_code !== methodCode;

  const ruleSet =
    (catalog.rule_sets || []).find((r) => r.family_code === familyCode && r.status === "active") ||
    (catalog.rule_sets || []).find((r) => r.status === "active");
  const family = (catalog.families || []).find((f) => f.code === familyCode);
  return {
    shoeRows: incompatible ? [] : shoeSet?.rows || [],
    profiles: ruleSet?.profiles || DEFAULT_PROFILES,
    consistencyTolCm: ruleSet?.consistency_tol_cm ?? DEFAULT_CONSISTENCY_TOL_CM,
    progressionCm: ruleSet?.progression_cm ?? DEFAULT_PROGRESSION_CM,
    familyHasEnoughRefs: !!(shoeSet && shoeSet.rows && shoeSet.rows.length >= 3),
    methodCompatible: !incompatible,
    referenceStatus: shoeSet?.status || (incompatible ? "sin_referencia" : "sin_referencia"),
    shoeSet: incompatible ? null : shoeSet,
    ruleSet,
    family,
  };
}

export async function saveSizeAnalysis(payload) {
  const { data, error } = await supabase.rpc("rpc_admin_save_size_analysis", { p_payload: payload });
  if (error) {
    const err = new Error(error.message || "No se pudo guardar el análisis en Supabase.");
    err.code = "FIT_PERSISTENCE_UNAVAILABLE";
    err.cause = error;
    throw err;
  }
  return { ...data, source: "rpc" };
}

export async function listSizeAnalyses(limit = 50) {
  try {
    const { data, error } = await supabase.rpc("rpc_admin_list_size_analyses", { p_limit: limit });
    if (error) throw error;
    return { rows: data || [], source: "rpc", persistence_enabled: true };
  } catch (error) {
    console.warn("[fit-module] list RPC no disponible:", error?.message || error);
    return {
      rows: [],
      source: "unavailable",
      persistence_enabled: false,
      warning:
        "Historial no disponible: la migración 421 / RPC aún no está aplicada o no hay sesión con permiso.",
    };
  }
}

export async function getSizeAnalysis(id) {
  const { data, error } = await supabase.rpc("rpc_admin_get_size_analysis", { p_id: id });
  if (error) throw error;
  return { ...data, source: "rpc" };
}

async function callFitRpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

export function searchProductsForFit(query, limit = 20) {
  return callFitRpc("rpc_admin_search_products_for_fit", {
    p_query: String(query || "").trim(),
    p_limit: limit,
  });
}

/** Asigna products.size_chart_id (la guía ML). El trigger 378 exige tabla completa y no archivada. */
export async function assignProductSizeChart(productId, chartId) {
  if (!productId || !chartId) throw new Error("Producto y tabla son obligatorios.");
  const { error } = await supabase
    .from("products")
    .update({ size_chart_id: chartId })
    .eq("id", productId);
  if (error) throw error;
  return { product_id: productId, size_chart_id: chartId };
}

/** Miniatura principal del producto vía variant_images (sin tocar RPC 422). */
export async function fetchProductThumbUrl(productId) {
  if (!productId) return null;
  const { data: variants, error: variantError } = await supabase
    .from("product_variants")
    .select("id")
    .eq("product_id", productId)
    .limit(12);
  if (variantError) throw variantError;
  const ids = (variants || []).map((row) => row.id).filter(Boolean);
  if (!ids.length) return null;

  const { data: images, error: imageError } = await supabase
    .from("variant_images")
    .select("url, public_id, is_main, position, variant_id")
    .in("variant_id", ids)
    .order("position", { ascending: true })
    .limit(40);
  if (imageError) throw imageError;
  if (!images?.length) return null;

  const preferred =
    images.find((img) => img.is_main) ||
    images.find((img) => img.url || img.public_id) ||
    images[0];
  if (!preferred) return null;

  if (preferred.public_id) {
    return `https://res.cloudinary.com/dnuedzuzm/image/upload/f_auto,q_auto,c_scale,w_200/${preferred.public_id}`;
  }
  const url = preferred.url || "";
  if (url.includes("res.cloudinary.com") && url.includes("/image/upload/")) {
    return url.replace("/upload/", "/upload/f_auto,q_auto,c_scale,w_200/");
  }
  return url || null;
}

export function getProductFit(productId) {
  return callFitRpc("rpc_admin_get_product_fit", { p_product_id: productId });
}

export function assignProductFit(payload) {
  return callFitRpc("rpc_admin_assign_product_fit", { p_payload: payload });
}

export function previewBulkFitAssign(payload) {
  return callFitRpc("rpc_admin_preview_bulk_fit_assign", { p_payload: payload });
}

export function bulkAssignProductFit(payload) {
  return callFitRpc("rpc_admin_bulk_assign_product_fit", { p_payload: payload });
}

export function saveProductSizeLabels(payload) {
  return callFitRpc("rpc_admin_save_product_size_labels", { p_payload: payload });
}

export function saveProductFitBundle(payload) {
  return callFitRpc("rpc_admin_save_product_fit_bundle", { p_payload: payload });
}

export function clearProductFit(productId, reason = null) {
  return callFitRpc("rpc_admin_clear_product_fit", {
    p_product_id: productId,
    p_reason: reason,
  });
}

export function getSizeEquivalences(productIds) {
  return callFitRpc("rpc_admin_get_size_equivalences", { p_product_ids: productIds });
}

export function listFitReusableConfigs() {
  return callFitRpc("rpc_admin_list_fit_reusable_configs");
}

export function saveFitReusableConfig(payload) {
  return callFitRpc("rpc_admin_save_fit_reusable_config", { p_payload: payload });
}

export function fitMlPreflight(productId) {
  return callFitRpc("rpc_admin_fit_ml_preflight", { p_product_id: productId });
}

export function previewCommercialCurve(payload) {
  return callFitRpc("rpc_admin_preview_commercial_curve", { p_payload: payload });
}

export function fitErrorMessage(error) {
  const msg = error?.message || String(error || "Error desconocido");
  if (error?.code === "FIT_PERSISTENCE_UNAVAILABLE" || /FIT_PERSISTENCE_UNAVAILABLE/i.test(msg)) {
    return "No se puede guardar: Supabase no tiene el módulo 421 disponible. El cálculo local sigue activo.";
  }
  if (/FIT_MODULE_FORBIDDEN|42501/i.test(msg)) return "No tenés permiso para esta acción (módulo Productos).";
  if (/FIT_MODULE_FAMILY/i.test(msg)) return "Familia no válida para el analizador.";
  if (/FIT_MODULE_PRODUCT/i.test(msg)) return "Producto no encontrado.";
  if (/FIT_MODULE_POLICY/i.test(msg)) return "Política de numeración no válida.";
  if (/FIT_MODULE_LABELS/i.test(msg)) return "Revisá las equivalencias de talles.";
  if (/FIT_MODULE_INCOMPLETE/i.test(msg)) {
    return "Equivalencias incompletas: el producto no puede quedar operativo con numeración corregida.";
  }
  if (/FIT_MODULE_BAD_PAYLOAD/i.test(msg)) return "Faltan datos válidos para completar la acción.";
  if (/FIT_MODULE_NOT_FOUND/i.test(msg)) return "Análisis no encontrado.";
  if (/Could not find the function|PGRST202|404/i.test(msg)) {
    return "RPC del módulo de talles no disponible (¿migración 421/422 aplicada?).";
  }
  return msg;
}
