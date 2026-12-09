// admin/product-fit-control.js — Control de calce FYL para el formulario de producto.
// Es independiente de product-size-chart.js: guía ML y calce FYL no se mezclan.
// En Productos la ficha es mínima (familia + perfil). Los talles comerciales se
// cargan por variante más abajo; la curva/corrección vive en la Guía de calce.
import {
  fitErrorMessage,
  getProductFit,
  listFitReusableConfigs,
  loadFitCatalog,
} from "./fit-module-api.js?v=m260607";
import {
  commercialCorrectionAllowed,
  commercialCorrectionSource,
  setFitCommercialTestMode,
} from "./fit-rollout-flags.js?v=m260607";

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.appendChild(child);
  return node;
}

function labelsFromMap(commercialToFactoryMap, policy) {
  if (commercialToFactoryMap instanceof Map) {
    return [...commercialToFactoryMap].map(([commercialSize, factorySize]) => ({
      commercial_size: String(commercialSize),
      factory_size: String(factorySize),
      numbering_policy: policy,
    }));
  }
  if (Array.isArray(commercialToFactoryMap)) {
    return commercialToFactoryMap.map((item) => ({
      commercial_size: String(item.commercial_size),
      factory_size: String(item.factory_size),
      numbering_policy: item.numbering_policy || policy,
    }));
  }
  return Object.entries(commercialToFactoryMap || {}).map(([commercialSize, factorySize]) => ({
    commercial_size: commercialSize,
    factory_size: String(factorySize),
    numbering_policy: policy,
  }));
}

function policyLabel(policy) {
  if (policy === "commercial_corrected") return "numeración comercial corregida";
  if (policy === "shared_base") return "base compartida";
  return "numeración original";
}

export function createProductFitControl({
  getProductId,
  canEdit,
  getCategory,
  hasVariants = () => false,
  onApplyCommercialSizes = () => {},
}) {
  // hasVariants / onApplyCommercialSizes se conservan en la firma por compatibilidad
  // con products.js; la curva comercial ya no se ofrece en esta ficha.
  void hasVariants;
  void onApplyCommercialSizes;

  const state = {
    loaded: false,
    loadError: null,
    families: [],
    configs: [],
    assignment: null,
  };

  const section = el("section", { className: "section-card product-fit-control" });
  const family = el("select");
  const profile = el("select");
  // Controles avanzados: se conservan en estado/payload, no se muestran en la ficha.
  const config = el("select");
  const policy = el("select");
  const status = el("div", { className: "fit-muted" });

  function selectedConfig() {
    return state.configs.find((item) => item.id === config.value) || null;
  }

  function defaultShift() {
    const reusable = selectedConfig();
    if (reusable) return Number(reusable.suggested_shift || 0);
    return profile.value === "A" ? -2 : profile.value === "B" ? -1 : 0;
  }

  function renderFamilies() {
    family.replaceChildren(el("option", { value: "", text: "Sin asignación FYL" }));
    for (const item of state.families) {
      family.appendChild(el("option", { value: item.code, text: item.name }));
    }
  }

  function renderConfigs() {
    config.replaceChildren(el("option", { value: "", text: "Sin configuración reutilizable" }));
    for (const item of state.configs) {
      config.appendChild(
        el("option", {
          value: item.id,
          text: `${item.name} · perfil ${item.profile_code}`,
        })
      );
    }
  }

  function setEditable() {
    const editable = !!canEdit();
    family.disabled = !editable;
    profile.disabled = !editable;
    config.disabled = !editable;
    policy.disabled = !editable;
  }

  function refreshVisibility() {
    const visible = getCategory() === "Calzado" || !!state.assignment;
    section.hidden = !visible;
  }

  family.addEventListener("change", () => {
    if (!family.value) {
      profile.value = "";
      config.value = "";
      policy.value = "keep_original";
    }
  });
  profile.addEventListener("change", () => {
    if (profile.value === "D") policy.value = "keep_original";
    else if (
      commercialCorrectionAllowed() &&
      ["A", "B"].includes(profile.value) &&
      policy.value === "keep_original"
    ) {
      policy.value = "commercial_corrected";
    } else if (!commercialCorrectionAllowed() && policy.value === "commercial_corrected") {
      policy.value = "keep_original";
    }
  });

  profile.append(
    el("option", { value: "", text: "Sin perfil" }),
    ...["A", "B", "C", "D"].map((code) => el("option", { value: code, text: `Perfil ${code}` }))
  );
  policy.append(
    el("option", { value: "keep_original", text: "Mantener numeración original" }),
    el("option", {
      value: "commercial_corrected",
      text: "Numeración comercial corregida",
      disabled: !commercialCorrectionAllowed(),
    }),
    el("option", { value: "shared_base", text: "Base compartida" })
  );

  if (typeof window !== "undefined") {
    window.fylFitCommercialTest = {
      enable: () => setFitCommercialTestMode(true),
      disable: () => setFitCommercialTestMode(false),
      status: () => commercialCorrectionSource(),
    };
  }

  const testBanner =
    commercialCorrectionSource() === "test"
      ? el("div", {
          className: "fit-banner",
          text: "MODO PRUEBA (solo este navegador): corrección comercial habilitada en Guía/Analizador. En Productos no se muestra curva: los talles se cargan por variante. Desactivar: ?fit_commercial_test=0",
        })
      : null;

  section.append(
    ...[
      el("h3", { text: "Calce FYL" }),
      testBanner,
      el("div", {
        className: "fit-banner",
        text: "Calce FYL describe cómo calza. Los talles se cargan por color más abajo; tabla ML y medición en la Guía de calce.",
      }),
      el("div", { className: "fit-grid" }, [
        el("label", {}, [el("span", { text: "Familia" }), family]),
        el("label", {}, [el("span", { text: "Perfil A–D" }), profile]),
      ]),
      el("a", {
        href: "./size-charts.html#guide",
        text: "Abrir Guía de calce",
        target: "_blank",
        rel: "noopener",
      }),
      status,
    ].filter(Boolean)
  );

  async function init() {
    state.loaded = false;
    state.loadError = null;
    try {
      const catalog = await loadFitCatalog();
      let configs = [];
      try {
        configs = (await listFitReusableConfigs()) || [];
      } catch (configError) {
        console.warn("[product-fit] configs 422 no disponibles:", configError?.message || configError);
      }
      state.families = (catalog.families || []).filter((item) => item.code !== "apparel");
      state.configs = configs;
      state.loaded = true;
      renderFamilies();
      renderConfigs();
      const productId = getProductId();
      if (productId) await setProduct(productId);
      else resetForNew();
    } catch (error) {
      state.loadError = fitErrorMessage(error);
      status.textContent = `No se pudo cargar calce FYL: ${state.loadError}`;
    }
    setEditable();
    refreshVisibility();
  }

  async function setProduct(productOrId) {
    const productId = typeof productOrId === "object" ? productOrId?.id : productOrId;
    state.assignment = null;
    if (!productId) {
      resetForNew();
      return;
    }
    try {
      const detail = await getProductFit(productId);
      state.assignment = detail?.assignment || null;
      family.value = state.assignment?.family_code || "";
      profile.value = state.assignment?.profile_code || "";
      config.value = state.assignment?.reusable_config_id || "";
      policy.value = state.assignment?.numbering_policy || "keep_original";
      status.textContent = state.assignment
        ? `Asignación actual: perfil ${state.assignment.profile_code} · ${policyLabel(state.assignment.numbering_policy)}.`
        : "Sin asignación FYL. Usá la Guía de calce para medir y asignar.";
    } catch (error) {
      status.textContent = fitErrorMessage(error);
    }
    refreshVisibility();
  }

  function resetForNew() {
    state.assignment = null;
    family.value = getCategory() === "Calzado" ? "femenino" : "";
    profile.value = "";
    config.value = "";
    policy.value = "keep_original";
    status.textContent = "Sin asignación FYL. Podés fijar familia/perfil acá o hacerlo desde la Guía.";
    refreshVisibility();
  }

  function getAssignmentPayload(productIdOverride) {
    if (!family.value) return null;
    const reusable = selectedConfig();
    const profileCode = profile.value || reusable?.profile_code;
    if (!profileCode) return null;
    let numberingPolicy = policy.value || "keep_original";
    if (
      !commercialCorrectionAllowed() &&
      numberingPolicy === "commercial_corrected" &&
      state.assignment?.numbering_policy !== "commercial_corrected"
    ) {
      numberingPolicy = "keep_original";
    }
    return {
      product_id: productIdOverride || getProductId() || undefined,
      family_code: family.value,
      profile_code: profileCode,
      reusable_config_id: config.value || undefined,
      numbering_policy: numberingPolicy,
      suggested_shift: defaultShift(),
      reference_status: reusable?.reference_status || "provisional",
      base_type: reusable?.base_type || (numberingPolicy === "shared_base" ? "compartida" : "individual"),
      source: config.value ? "reusable_config" : "direct_profile",
      reason: state.assignment ? "Actualización desde ficha de producto" : "Alta desde ficha de producto",
      allow_overwrite: !!state.assignment,
    };
  }

  function getCurveLabelMap() {
    // La curva ya no se arma en Productos (talles por variante / Guía).
    return null;
  }

  function getLabelsPayload(commercialToFactoryMap, productIdOverride) {
    if (!commercialToFactoryMap) return null;
    const labels = labelsFromMap(commercialToFactoryMap, policy.value);
    const productId = productIdOverride || getProductId();
    if (!productId || !labels.length) return null;
    return {
      product_id: productId,
      numbering_policy: policy.value,
      labels,
    };
  }

  return {
    element: section,
    init,
    setProduct,
    resetForNew,
    refreshVisibility,
    refreshEditable: setEditable,
    getAssignmentPayload,
    getLabelsPayload,
    getCurveLabelMap,
  };
}
