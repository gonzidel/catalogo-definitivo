// admin/fit-bulk-ui.js — Asignación masiva controlada mediante configuración reutilizable.
import {
  bulkAssignProductFit,
  fitErrorMessage,
  listFitReusableConfigs,
  previewBulkFitAssign,
  searchProductsForFit,
} from "./fit-module-api.js?v=m260607";
import { commercialCorrectionAllowed } from "./fit-rollout-flags.js?v=m260607";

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

function parseIds(value) {
  return String(value || "")
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export async function mountFitBulkPanel(
  root,
  { showMessage = () => {}, allowEdit = true } = {}
) {
  const state = {
    configs: [],
    selectedSearchIds: new Set(),
    preview: null,
  };
  const wrap = el("div", { className: "fit-bulk" });
  root.replaceChildren(el("div", { className: "loading", text: "Cargando configuraciones…" }));

  const configSelect = el("select");
  const idsInput = el("textarea", {
    rows: 4,
    placeholder: "Pegá UUID de productos separados por coma, espacio o línea",
  });
  const query = el("input", {
    type: "search",
    placeholder: "Buscar productos por nombre, código o SKU",
  });
  const searchResults = el("div", { className: "fit-product-results" });
  const previewBox = el("div");
  const overwrite = el("input", { type: "checkbox" });
  const reason = el("textarea", {
    rows: 2,
    placeholder: "Motivo obligatorio para reemplazar asignaciones existentes",
    disabled: true,
  });

  function selectedConfig() {
    return state.configs.find((item) => item.id === configSelect.value) || null;
  }

  function productIds() {
    return [...new Set([...parseIds(idsInput.value), ...state.selectedSearchIds])];
  }

  function invalidatePreview() {
    state.preview = null;
    previewBox.replaceChildren(
      el("p", { className: "fit-muted", text: `${productIds().length} producto(s) preparado(s). Generá la vista previa antes de confirmar.` })
    );
    confirmButton.disabled = true;
  }

  function paintSearchResults(rows) {
    searchResults.replaceChildren();
    if (!rows.length) {
      searchResults.appendChild(el("div", { className: "empty-state", text: "Sin resultados." }));
      return;
    }
    for (const item of rows) {
      const checkbox = el("input", {
        type: "checkbox",
        checked: state.selectedSearchIds.has(item.id),
        onChange: () => {
          if (checkbox.checked) state.selectedSearchIds.add(item.id);
          else state.selectedSearchIds.delete(item.id);
          invalidatePreview();
        },
      });
      searchResults.appendChild(
        el("label", { className: "fit-product-option" }, [
          checkbox,
          el("span", {}, [
            el("strong", { text: item.name || item.handle || item.id }),
            el("small", {
              text: `${item.handle || item.id} · ${
                item.fit_profile_code ? `actual ${item.fit_profile_code}` : "sin calce FYL"
              } · ${(item.commercial_sizes || []).join(", ") || "sin talles"}`,
            }),
          ]),
        ])
      );
    }
  }

  async function search() {
    if (!query.value.trim()) return showMessage("Ingresá un término para buscar.", "error");
    searchButton.disabled = true;
    try {
      paintSearchResults((await searchProductsForFit(query.value, 40)) || []);
    } catch (error) {
      searchResults.replaceChildren(el("div", { className: "message error", text: fitErrorMessage(error) }));
    } finally {
      searchButton.disabled = false;
    }
  }

  function paintPreview(data) {
    const items = data?.items || [];
    previewBox.replaceChildren();
    if (!items.length) {
      previewBox.appendChild(el("div", { className: "empty-state", text: "No hay productos para previsualizar." }));
      confirmButton.disabled = true;
      return;
    }
    const overwriteCount = items.filter((item) => item.status === "would_overwrite").length;
    const incompatible = items.filter((item) => item.status === "incompatible").length;
    previewBox.appendChild(
      el("div", {
        className: overwriteCount || incompatible ? "fit-banner" : "message success",
        text: `${items.length} producto(s): ${
          items.filter((item) => item.status === "would_assign").length
        } nuevos, ${overwriteCount} reemplazos, ${incompatible} incompatibles.`,
      })
    );
    for (const item of items) {
      previewBox.appendChild(
        el("div", { className: "fit-card" }, [
          el("strong", { text: item.name || item.product_id }),
          el("p", {
            className: "fit-muted",
            text: [
              item.status,
              item.existing_profile ? `actual ${item.existing_profile}` : null,
              item.size_chart_id ? "guía ML separada (no se modifica)" : null,
              item.reason,
            ].filter(Boolean).join(" · "),
          }),
        ])
      );
    }
    confirmButton.disabled = !allowEdit || incompatible === items.length;
  }

  async function preview() {
    const config = selectedConfig();
    const ids = productIds();
    if (!config) return showMessage("Elegí una configuración reutilizable.", "error");
    if (!ids.length) return showMessage("Pegá o seleccioná al menos un producto.", "error");
    previewButton.disabled = true;
    previewBox.replaceChildren(el("div", { className: "loading", text: "Calculando impacto…" }));
    try {
      state.preview = await previewBulkFitAssign({
        product_ids: ids,
        reusable_config_id: config.id,
      });
      paintPreview(state.preview);
    } catch (error) {
      state.preview = null;
      previewBox.replaceChildren(el("div", { className: "message error", text: fitErrorMessage(error) }));
    } finally {
      previewButton.disabled = false;
    }
  }

  async function confirm() {
    const config = selectedConfig();
    const ids = productIds();
    if (!state.preview) return showMessage("Generá la vista previa antes de confirmar.", "error");
    if (overwrite.checked && !reason.value.trim()) {
      return showMessage("Indicá el motivo del reemplazo masivo.", "error");
    }
    confirmButton.disabled = true;
    try {
      const response = await bulkAssignProductFit({
        product_ids: ids,
        reusable_config_id: config.id,
        source: "reusable_config",
        allow_overwrite: overwrite.checked,
        reason: reason.value.trim() || undefined,
      });
      showMessage(
        `Proceso masivo terminado: ${response?.ok || 0} aplicada(s), ${response?.skipped || 0} omitida(s), ${response?.incompatible || 0} incompatible(s).`,
        response?.incompatible ? "error" : "success"
      );
      invalidatePreview();
    } catch (error) {
      showMessage(fitErrorMessage(error), "error");
      confirmButton.disabled = false;
    }
  }

  const searchButton = el("button", { type: "submit", text: "Buscar", onClick: (event) => {
    event.preventDefault();
    search();
  } });
  const previewButton = el("button", {
    type: "button",
    text: "Previsualizar impacto",
    onClick: preview,
  });
  const confirmButton = el("button", {
    type: "button",
    className: "btn-primary",
    text: allowEdit ? "Confirmar asignación masiva" : "Sin permiso para asignar",
    disabled: true,
    onClick: confirm,
  });

  idsInput.addEventListener("input", invalidatePreview);
  configSelect.addEventListener("change", invalidatePreview);
  overwrite.addEventListener("change", () => {
    reason.disabled = !overwrite.checked;
  });

  wrap.append(
    el("p", {
      className: "fit-lead",
      text: "Aplicá una configuración reutilizable a varios productos. La vista previa no escribe datos.",
    }),
    el("div", {
      className: "fit-banner",
      text: "El calce FYL es independiente de la guía ML: size_chart_id no se modifica.",
    }),
    el("label", {}, [el("span", { text: "Configuración reutilizable" }), configSelect]),
    el("label", {}, [el("span", { text: "UUID de productos" }), idsInput]),
    el("div", { className: "list-toolbar" }, [query, searchButton]),
    searchResults,
    previewButton,
    previewBox,
    el("label", { className: "fit-radio" }, [
      overwrite,
      el("span", { text: "Permitir reemplazo de asignaciones existentes" }),
    ]),
    el("label", {}, [el("span", { text: "Motivo del reemplazo" }), reason]),
    confirmButton
  );
  root.replaceChildren(wrap);

  try {
    const allConfigs = (await listFitReusableConfigs()) || [];
    state.configs = commercialCorrectionAllowed()
      ? allConfigs
      : allConfigs.filter((item) => item.numbering_policy !== "commercial_corrected");
    configSelect.replaceChildren(el("option", { value: "", text: "Elegí una configuración" }));
    for (const config of state.configs) {
      configSelect.appendChild(
        el("option", {
          value: config.id,
          text: `${config.name} · ${config.family_code} · perfil ${config.profile_code}`,
        })
      );
    }
    if (!state.configs.length) {
      wrap.prepend(el("div", { className: "fit-banner", text: "No hay configuraciones reutilizables activas." }));
    }
  } catch (error) {
    configSelect.replaceChildren(el("option", { value: "", text: "No disponible" }));
    configSelect.disabled = true;
    wrap.prepend(el("div", { className: "message error", text: fitErrorMessage(error) }));
  }
  paintSearchResults([]);
  invalidatePreview();
}
