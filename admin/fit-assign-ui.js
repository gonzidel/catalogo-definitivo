// admin/fit-assign-ui.js — Asignación FYL de calce a uno o más productos.
// No lee ni modifica products.size_chart_id: la guía ML sigue siendo independiente.
import { PROFILE_META } from "./fit-analyzer-engine.js?v=m260612";
import { commercialCorrectionAllowed } from "./fit-rollout-flags.js?v=m260612";
import {
  assignProductFit,
  clearProductFit,
  fitErrorMessage,
  searchProductsForFit,
} from "./fit-module-api.js?v=m260612";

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

function profileDefaultPolicy(profile, baseType) {
  if (baseType === "compartida") return "shared_base";
  if (commercialCorrectionAllowed() && ["A", "B"].includes(profile)) {
    return "commercial_corrected";
  }
  return "keep_original";
}

function resultText(item) {
  const profile = item.fit_profile_code
    ? `Calce actual: ${item.fit_profile_code} · ${item.fit_numbering_policy || "sin política"}`
    : "Sin asignación FYL";
  const sizes = item.commercial_sizes?.length
    ? `Talles comerciales: ${item.commercial_sizes.join(", ")}`
    : "Sin talles comerciales";
  return `${profile} · ${sizes}`;
}

export function mountFitAssignPanel(
  root,
  {
    showMessage = () => {},
    analysisId = null,
    initialProfile = "",
    familyCode = "",
    suggestedShift = null,
    referenceStatus = "provisional",
    baseType = "individual",
    allowEdit = true,
  } = {}
) {
  const state = {
    analysisId,
    profileCode: initialProfile || "",
    suggestedProfile: initialProfile || "",
    familyCode: familyCode || "",
    suggestedShift,
    referenceStatus: referenceStatus || "provisional",
    baseType: baseType || "individual",
    products: [],
    selected: new Set(),
  };

  const wrap = el("div", { className: "fit-assign" });
  const context = el("div", { className: "fit-banner" });
  const warnings = el("div");
  const results = el("div", { className: "fit-product-results" });
  const summary = el("p", { className: "fit-muted" });
  const query = el("input", {
    type: "search",
    placeholder: "Nombre, código, SKU o UUID",
    autocomplete: "off",
  });
  const searchButton = el("button", { type: "submit", text: "Buscar" });
  const overwrite = el("input", { type: "checkbox" });
  const reason = el("textarea", {
    rows: 2,
    placeholder: "Motivo obligatorio al reemplazar una asignación",
  });

  const family = el("select");
  family.append(
    el("option", { value: "", text: analysisId ? "Según el análisis" : "Elegí familia" }),
    ...[
      ["femenino", "Calzado femenino"],
      ["masculino", "Calzado masculino"],
      ["infantil", "Calzado infantil"],
      ["bebe", "Calzado de bebés"],
      ["apparel", "Indumentaria"],
    ].map(([value, text]) => el("option", { value, text, selected: value === state.familyCode }))
  );
  const profile = el("select");
  profile.append(
    el("option", { value: "", text: analysisId ? "Según el análisis" : "Elegí perfil A–D" }),
    ...["A", "B", "C", "D"].map((code) =>
      el("option", {
        value: code,
        text: PROFILE_META[code]?.table_name || `Perfil ${code}`,
        selected: code === state.profileCode,
      })
    )
  );
  const policy = el("select");
  policy.append(
    el("option", {
      value: "",
      text: analysisId ? "Según el análisis" : "Política automática según perfil",
    }),
    el("option", { value: "keep_original", text: "Mantener numeración original" }),
    el("option", {
      value: "commercial_corrected",
      text: commercialCorrectionAllowed()
        ? "Numeración comercial corregida"
        : "Numeración comercial corregida (restringida)",
      disabled: !commercialCorrectionAllowed(),
    }),
    el("option", { value: "shared_base", text: "Base compartida" })
  );
  if (!analysisId) policy.value = profileDefaultPolicy(state.profileCode, state.baseType);

  function updateContext() {
    const source = state.analysisId
      ? `Análisis ${String(state.analysisId).slice(0, 8)}…`
      : "Asignación directa (sin análisis)";
    context.textContent = `${source}. Calce FYL separado de la guía ML (size_chart_id no se modifica).`;
  }

  function paintWarnings() {
    const items = [];
    const chosen = state.products.filter((item) => state.selected.has(item.id));
    const existing = chosen.filter((item) => item.fit_profile_code);
    if (existing.length) {
      items.push(
        `${existing.length} producto(s) ya tienen calce FYL. Se omitirán salvo que habilites reemplazo.`
      );
    }
    if (!commercialCorrectionAllowed()) {
      items.push(
        "Corrección comercial restringida para uso general: asigná con numeración original. Prueba local: ?fit_commercial_test=1"
      );
    }
    if (policy.value === "commercial_corrected" && state.referenceStatus === "sin_referencia") {
      items.push("No se puede corregir numeración sin referencias, salvo una excepción validada fuera de esta pantalla.");
    }
    if (policy.value === "commercial_corrected" && (profile.value || state.profileCode) === "D") {
      items.push("El perfil D en FYL V2 sugiere +1 talle comercial (Mercado Libre sigue sin correr hacia arriba).");
    }
    if (state.baseType === "compartida" && policy.value === "commercial_corrected") {
      items.push("Una base compartida no recibe corrección automática.");
    }
    if (chosen.some((item) => item.size_chart_id) && policy.value === "commercial_corrected") {
      items.push("Hay productos con guía ML. La asignación FYL no modifica esa guía.");
    }
    warnings.replaceChildren(
      ...items.map((text) => el("div", { className: "fit-banner", text }))
    );
    summary.textContent = `${state.selected.size} producto(s) seleccionado(s).`;
  }

  function paintResults() {
    results.replaceChildren();
    if (!state.products.length) {
      results.appendChild(
        el("div", { className: "empty-state", text: "Buscá productos para seleccionarlos." })
      );
      paintWarnings();
      return;
    }
    for (const item of state.products) {
      const checkbox = el("input", {
        type: "checkbox",
        checked: state.selected.has(item.id),
        onChange: () => {
          if (checkbox.checked) state.selected.add(item.id);
          else state.selected.delete(item.id);
          paintWarnings();
        },
      });
      results.appendChild(
        el("label", { className: "fit-product-option" }, [
          checkbox,
          el("span", {}, [
            el("strong", { text: item.name || item.handle || item.id }),
            el("small", {
              text: `${item.handle || item.id} · ${resultText(item)}`,
            }),
          ]),
        ])
      );
    }
    paintWarnings();
  }

  async function search() {
    const value = query.value.trim();
    if (!value) {
      showMessage("Ingresá un nombre, código, SKU o UUID.", "error");
      return;
    }
    searchButton.disabled = true;
    results.replaceChildren(el("div", { className: "loading", text: "Buscando productos…" }));
    try {
      state.products = (await searchProductsForFit(value, 30)) || [];
      paintResults();
    } catch (error) {
      state.products = [];
      results.replaceChildren(el("div", { className: "message error", text: fitErrorMessage(error) }));
    } finally {
      searchButton.disabled = false;
    }
  }

  async function assign() {
    if (!allowEdit) return showMessage("No tenés permiso para asignar calces.", "error");
    if (!state.selected.size) return showMessage("Seleccioná al menos un producto.", "error");
    if (!state.analysisId && (!family.value || !profile.value)) {
      return showMessage("Elegí familia y perfil para una asignación directa.", "error");
    }
    if (overwrite.checked && !reason.value.trim()) {
      return showMessage("Indicá el motivo del reemplazo.", "error");
    }
    if (policy.value === "commercial_corrected" && !commercialCorrectionAllowed()) {
      return showMessage(
        "Corrección comercial restringida hasta verificar Zebra y smoke autenticado.",
        "error"
      );
    }
    if (policy.value === "commercial_corrected" && state.referenceStatus === "sin_referencia") {
      return showMessage("No se puede corregir numeración sin referencias.", "error");
    }

    const selectedProfile = profile.value || state.profileCode;
    const profileShift =
      selectedProfile === "A" ? -2 : selectedProfile === "B" ? -1 : 0;
    const payload = {
      product_ids: [...state.selected],
      analysis_id: state.analysisId || undefined,
      family_code: family.value || undefined,
      profile_code: profile.value || undefined,
      numbering_policy: policy.value || undefined,
      suggested_shift:
        policy.value
          ? selectedProfile === state.suggestedProfile && state.suggestedShift != null
            ? Number(state.suggestedShift)
            : profileShift
          : undefined,
      reference_status: state.referenceStatus || undefined,
      base_type: state.baseType || undefined,
      source: state.analysisId ? "analysis" : "direct_profile",
      allow_overwrite: overwrite.checked,
      reason: reason.value.trim() || undefined,
    };

    assignButton.disabled = true;
    try {
      const response = await assignProductFit(payload);
      showMessage(
        `Asignación terminada: ${response?.ok || 0} aplicada(s), ${response?.skipped || 0} omitida(s), ${response?.incompatible || 0} incompatible(s).`,
        response?.incompatible ? "error" : "success"
      );
      await search();
    } catch (error) {
      showMessage(fitErrorMessage(error), "error");
    } finally {
      assignButton.disabled = !allowEdit;
    }
  }

  family.addEventListener("change", () => {
    state.familyCode = family.value;
  });
  profile.addEventListener("change", () => {
    state.profileCode = profile.value;
    if (!state.analysisId) policy.value = profileDefaultPolicy(profile.value, state.baseType);
    paintWarnings();
  });
  policy.addEventListener("change", paintWarnings);
  overwrite.addEventListener("change", () => {
    reason.disabled = !overwrite.checked;
    paintWarnings();
  });
  reason.disabled = true;

  const form = el("form", { onSubmit: (event) => {
    event.preventDefault();
    search();
  } }, [
    el("div", { className: "list-toolbar" }, [query, searchButton]),
  ]);
  const assignButton = el("button", {
    type: "button",
    className: "btn-primary",
    text: allowEdit ? "Asignar calce FYL" : "Sin permiso para asignar",
    disabled: !allowEdit,
    onClick: assign,
  });

  async function clearSelected() {
    if (!allowEdit) return;
    if (!state.selected.size) return showMessage("Seleccioná al menos un producto.", "error");
    const why = reason.value.trim() || "Eliminación de asignación FYL";
    let cleared = 0;
    for (const productId of state.selected) {
      try {
        const result = await clearProductFit(productId, why);
        if (result?.cleared) cleared += 1;
      } catch (error) {
        showMessage(fitErrorMessage(error), "error");
        return;
      }
    }
    showMessage(
      `Asignación eliminada en ${cleared} producto(s). Las equivalencias de talles se conservan.`
    );
    await search();
  }

  const clearButton = el("button", {
    type: "button",
    className: "btn",
    text: allowEdit ? "Quitar asignación (conserva equivalencias)" : "Sin permiso",
    disabled: !allowEdit,
    onClick: clearSelected,
  });

  wrap.append(
    el("p", {
      className: "fit-lead",
      text: "Seleccioná productos y asignales el perfil de calce FYL. Esto no cambia talles, stock, SKU ni guía ML.",
    }),
    context,
    el("div", { className: "fit-grid" }, [
      el("label", {}, [el("span", { text: "Familia" }), family]),
      el("label", {}, [el("span", { text: "Perfil A–D" }), profile]),
      el("label", {}, [el("span", { text: "Política de numeración" }), policy]),
    ]),
    form,
    results,
    summary,
    warnings,
    el("label", { className: "fit-radio" }, [
      overwrite,
      el("span", { text: "Reemplazar asignaciones existentes" }),
    ]),
    el("label", {}, [el("span", { text: "Motivo del reemplazo / baja" }), reason]),
    assignButton,
    clearButton
  );
  root.replaceChildren(wrap);
  updateContext();
  paintResults();

  return {
    setAnalysis(next = {}) {
      state.analysisId = next.analysisId || null;
      state.profileCode = next.initialProfile || "";
      state.suggestedProfile = next.initialProfile || "";
      state.familyCode = next.familyCode || "";
      state.suggestedShift = next.suggestedShift ?? null;
      state.referenceStatus = next.referenceStatus || "provisional";
      state.baseType = next.baseType || "individual";
      family.value = state.familyCode;
      profile.value = state.profileCode;
      policy.value = "";
      updateContext();
      paintWarnings();
    },
    search,
  };
}
