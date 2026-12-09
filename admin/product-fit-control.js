// admin/product-fit-control.js — Control de calce FYL para el formulario de producto.
// Es independiente de product-size-chart.js: guía ML y calce FYL no se mezclan.
// En Productos la ficha es mínima (familia + perfil). Curva comercial, política y
// configs reutilizables viven en Talles y calces (Guía / Analizador / Maestras).
import { buildCommercialCurve } from "./fit-analyzer-engine.js?v=m260607";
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

function splitSizes(value) {
  return [...new Set(
    String(value || "")
      .split(/[\n,;]+/)
      .map((item) => item.trim())
      .filter(Boolean)
  )];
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
  const state = {
    loaded: false,
    loadError: null,
    families: [],
    configs: [],
    assignment: null,
    curve: null,
  };

  const section = el("section", { className: "section-card product-fit-control" });
  const family = el("select");
  const profile = el("select");
  // Controles avanzados: se conservan en estado/payload, no se muestran en la ficha.
  const config = el("select");
  const policy = el("select");
  const status = el("div", { className: "fit-muted" });
  const factorySizes = el("textarea", {
    rows: 3,
    placeholder: "Ej.: 35, 36, 37, 38 o 37/38",
  });
  const confirmCorrection = el("input", { type: "checkbox" });
  const curveBox = el("div");
  const newProductBox = el("div", { className: "fit-card" });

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
    for (const control of [family, profile, config, policy, factorySizes, confirmCorrection, applyButton]) {
      control.disabled = !editable;
    }
    if (!commercialCorrectionAllowed()) {
      factorySizes.disabled = true;
      confirmCorrection.disabled = true;
      applyButton.disabled = true;
    }
  }

  function canShowCommercialCurve() {
    return commercialCorrectionAllowed() && !getProductId() && !hasVariants();
  }

  function refreshVisibility() {
    const visible = getCategory() === "Calzado" || !!state.assignment;
    section.hidden = !visible;
    // La curva solo aparece con corrección habilitada (flag o modo prueba) y producto nuevo.
    newProductBox.hidden = !canShowCommercialCurve();
  }

  function applyConfig() {
    const reusable = selectedConfig();
    if (!reusable) return;
    family.value = reusable.family_code || "";
    profile.value = reusable.profile_code || "";
    policy.value = reusable.numbering_policy || "keep_original";
    if (!commercialCorrectionAllowed() && policy.value === "commercial_corrected") {
      policy.value = "keep_original";
    }
    confirmCorrection.checked = policy.value !== "commercial_corrected";
    previewCurve();
  }

  function previewCurve() {
    const sizes = splitSizes(factorySizes.value);
    state.curve = buildCommercialCurve({
      factorySizes: sizes,
      profileCode: profile.value || "C",
      numberingPolicy: policy.value,
      suggestedShift: defaultShift(),
      confirmCorrection: confirmCorrection.checked,
    });
    curveBox.replaceChildren();
    if (!sizes.length) {
      curveBox.appendChild(el("p", { className: "fit-muted", text: "Ingresá talles de fábrica para previsualizar." }));
      applyButton.disabled = true;
      return;
    }
    curveBox.appendChild(
      el("p", {
        className: "fit-preview",
        text: state.curve.rows
          .map((row) => `${row.factory_size} fábrica → ${row.commercial_size} comercial`)
          .join(" · "),
      })
    );
    if (!state.curve.ready_to_persist) {
      curveBox.appendChild(
        el("div", {
          className: "fit-banner",
          text: "La corrección se muestra solo como sugerencia. Confirmala antes de aplicarla a los talles comerciales.",
        })
      );
    }
    applyButton.disabled = !canEdit() || !state.curve.ready_to_persist || !commercialCorrectionAllowed();
  }

  function applyCurve() {
    if (!state.curve?.ready_to_persist || !commercialCorrectionAllowed()) return;
    onApplyCommercialSizes(state.curve.rows.map((row) => row.commercial_size));
    status.textContent = "Talles comerciales aplicados a la UI. Guardá el producto para persistirlos.";
  }

  const applyButton = el("button", {
    type: "button",
    className: "btn-primary",
    text: "Aplicar talles comerciales",
    onClick: applyCurve,
  });

  family.addEventListener("change", () => {
    if (!family.value) {
      profile.value = "";
      config.value = "";
      policy.value = "keep_original";
    }
    previewCurve();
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
    confirmCorrection.checked = policy.value !== "commercial_corrected";
    previewCurve();
  });
  config.addEventListener("change", applyConfig);
  policy.addEventListener("change", () => {
    confirmCorrection.checked = policy.value !== "commercial_corrected";
    previewCurve();
  });
  factorySizes.addEventListener("input", previewCurve);
  confirmCorrection.addEventListener("change", previewCurve);

  profile.append(
    el("option", { value: "", text: "Sin perfil" }),
    ...["A", "B", "C", "D"].map((code) => el("option", { value: code, text: `Perfil ${code}` }))
  );
  policy.append(
    el("option", { value: "keep_original", text: "Mantener numeración original" }),
    el("option", {
      value: "commercial_corrected",
      text: commercialCorrectionAllowed()
        ? commercialCorrectionSource() === "test"
          ? "Numeración comercial corregida (modo prueba)"
          : "Numeración comercial corregida"
        : "Numeración comercial corregida (restringida)",
      disabled: !commercialCorrectionAllowed(),
    }),
    el("option", { value: "shared_base", text: "Base compartida" })
  );

  newProductBox.append(
    el("h3", { text: "Curva comercial para producto nuevo" }),
    el("p", {
      className: "fit-muted",
      text: "Modo prueba: 1) Elegí familia/perfil. 2) Ingresá la curva de fábrica. 3) Confirmá la comercial sugerida. 4) Aplicá y usá Generar en cada color. En uso diario preferí la Guía de calce.",
    }),
    el("label", {}, [el("span", { text: "Talles de fábrica" }), factorySizes]),
    el("label", { className: "fit-radio" }, [
      confirmCorrection,
      el("span", { text: "Confirmo aplicar la corrección sugerida a la numeración comercial" }),
    ]),
    curveBox,
    applyButton,
    el("p", {
      className: "fit-muted",
      text: "Si ya guardaste variantes, no se renombra su numeración. Los colores nuevos reutilizan la curva comercial confirmada (sin segunda corrección).",
    })
  );
  newProductBox.hidden = true;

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
          text: "MODO PRUEBA (solo este navegador): corrección comercial habilitada temporalmente. El flag global sigue en false. Desactivar: ?fit_commercial_test=0 o localStorage.removeItem('fyl_fit_commercial_test').",
        })
      : null;

  const sectionChildren = [
    el("h3", { text: "Calce FYL" }),
    testBanner,
    el("div", {
      className: "fit-banner",
      text: "Calce FYL describe cómo calza. La tabla ML y los talles se gestionan aparte (selector arriba / Guía de calce).",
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
    newProductBox,
  ].filter(Boolean);
  section.append(...sectionChildren);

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
      if (!commercialCorrectionAllowed() && policy.value === "commercial_corrected") {
        // Conservamos el valor en el select oculto para no pisar al guardar, pero no lo sugerimos.
      }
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
    factorySizes.value = "";
    confirmCorrection.checked = policy.value !== "commercial_corrected";
    status.textContent = "Sin asignación FYL. Podés fijar familia/perfil acá o hacerlo desde la Guía.";
    previewCurve();
    refreshVisibility();
  }

  function getAssignmentPayload(productIdOverride) {
    if (!family.value) return null;
    const reusable = selectedConfig();
    const profileCode = profile.value || reusable?.profile_code;
    if (!profileCode) return null;
    // Sin UI de política: conservar la ya asignada; en altas nuevas, keep_original
    // salvo modo prueba/flag (donde el perfil A/B puede haber seteado commercial_corrected).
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
    if (!state.curve?.rows?.length) return null;
    return state.curve.rows.map((row) => ({
      commercial_size: row.commercial_size,
      factory_size: row.factory_size,
      numbering_policy: policy.value,
    }));
  }

  function getLabelsPayload(commercialToFactoryMap, productIdOverride) {
    const source = commercialToFactoryMap || getCurveLabelMap();
    const labels = labelsFromMap(source, policy.value);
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
