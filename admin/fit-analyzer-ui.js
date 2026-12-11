// admin/fit-analyzer-ui.js — Analizador operativo: producto → medir → asignar tabla FYL.
// Reutiliza searchProductsForFit / saveSizeAnalysis / assignProductFit. No toca el motor V2.2.
import {
  analyzeFit,
  NOMINAL_SYSTEMS,
  PROFILE_META,
  PROFILE_OFFSETS,
  formatOriginLabel,
} from "./fit-analyzer-engine.js?v=m260612";
import {
  assignProductFit,
  buildEngineCatalog,
  fetchProductThumbUrl,
  fitErrorMessage,
  getProductFit,
  saveSizeAnalysis,
  searchProductsForFit,
} from "./fit-module-api.js?v=m260612";
import { mountFitAssignPanel } from "./fit-assign-ui.js?v=m260612";
import { can } from "./auth-state.js?v=m260612";
import { formatCm, parseCm } from "./size-charts-core.js?v=m260612";

/** Productos de ejemplo solo para QA local (sin escrituras). */
export const QA_SAMPLE_PRODUCTS = Object.freeze([
  {
    id: "qa-sample-sin-tabla",
    name: "Sandalia QA (sin tabla)",
    handle: "qa-sandalia",
    category: "Calzado",
    fit_profile_code: null,
    fit_family_code: null,
    fit_numbering_policy: null,
    commercial_sizes: ["36", "37", "38"],
    skus: ["QA-SAN-36"],
    size_chart_id: "ml-chart-fake-ignored",
    // Miniatura local de ejemplo (SVG) para validar layout sin Cloudinary.
    thumb_url:
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="176" height="220" viewBox="0 0 176 220"><rect fill="#f3f4f6" width="176" height="220"/><text x="88" y="112" text-anchor="middle" fill="#9a3412" font-family="sans-serif" font-size="18">Sandalia</text></svg>'
      ),
  },
  {
    id: "qa-sample-con-tabla",
    name: "Zapato QA (perfil B)",
    handle: "qa-zapato-b",
    category: "Calzado",
    fit_profile_code: "B",
    fit_family_code: "femenino",
    fit_numbering_policy: "keep_original",
    commercial_sizes: ["36", "37", "38", "39"],
    skus: ["QA-ZAP-37"],
    size_chart_id: null,
    thumb_url:
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="176" height="220" viewBox="0 0 176 220"><rect fill="#eef2ff" width="176" height="220"/><text x="88" y="112" text-anchor="middle" fill="#3730a3" font-family="sans-serif" font-size="18">Zapato B</text></svg>'
      ),
  },
  {
    id: "qa-sample-apparel",
    name: "Remera QA (no calzado)",
    handle: "qa-remera",
    category: "Indumentaria",
    fit_profile_code: null,
    fit_family_code: null,
    commercial_sizes: ["M", "L"],
    skus: ["QA-REM-M"],
    size_chart_id: null,
  },
]);

export function isFootwearCategory(category) {
  return String(category || "").trim().toLowerCase() === "calzado";
}

export function productHasFylTable(product) {
  const code = product?.fit_profile_code;
  return !!(code && PROFILE_META[code]);
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "html") node.innerHTML = value;
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.appendChild(child);
  return node;
}

function warnLabel(code) {
  const map = {
    base_compartida_manual: "Base compartida: clasificá a mano; no hay corrección automática.",
    familia_sin_referencias: "Esta familia aún no tiene referencias dimensionales válidas.",
    familia_apparel: "Indumentaria fuera del analizador.",
    sin_mediciones: "Faltan mediciones.",
    metodo_incompatible: "Método incompatible con las referencias disponibles.",
    falta_tipo_calzado: "Elegí Abierto o Cerrado antes de clasificar.",
  };
  if (map[code]) return map[code];
  if (code.startsWith("ref_extrapolada:")) return `Referencia extrapolada en talle ${code.split(":")[1]}.`;
  if (code.startsWith("sin_referencia:")) return `Sin fila de referencia para ${code.split(":")[1]}.`;
  if (code.startsWith("inconsistencia_medidas:")) {
    return `Mediciones inconsistentes (dispersión ${code.split(":")[1]} cm). Revisá.`;
  }
  if (code.startsWith("desvio_extremo")) {
    return `Desvío negativo extremo (≤ −1,75 cm): requiere revisión adicional.`;
  }
  if (code.startsWith("cerca_limite:")) {
    const [, size, profile] = code.split(":");
    return `Aviso: talle ${size} cerca del límite del perfil ${profile} (±0,1 cm). No es REVIEW.`;
  }
  if (code.startsWith("candidato_exterior:")) {
    const [, size, profile] = code.split(":");
    return `REVIEW: talle ${size} fuera de A–D. Candidato orientativo ${profile} (clasificá a mano).`;
  }
  if (code.startsWith("fuera_de_rango_v2:")) {
    return `REVIEW: talle ${code.split(":")[1]} fuera de rangos A–D — clasificación manual.`;
  }
  if (code.startsWith("precision_invalida:")) {
    return `Medida de talle ${code.split(":")[1]} no respeta precisión de 1 mm.`;
  }
  if (code.startsWith("discrepancia_nominal_dimensional:")) {
    const [, nominal, dimensional] = code.split(":");
    return `Discrepancia: perfil nominal ${nominal} vs dimensional ${dimensional}.`;
  }
  return code;
}

function sizesOf(product) {
  const raw = product?.commercial_sizes;
  if (Array.isArray(raw)) return raw.map(String);
  return [];
}

export function openFitAssignForAnalysis(root, analysis, { showMessage, allowEdit } = {}) {
  const data = typeof analysis === "string" ? { id: analysis } : analysis || {};
  return mountFitAssignPanel(root, {
    showMessage,
    allowEdit,
    analysisId: data.id || data.analysis_id || null,
    initialProfile: data.decision_profile_code || data.auto_profile_code || "",
    familyCode: data.family_code || "",
    suggestedShift: data.decision_shift ?? data.auto_suggested_shift ?? null,
    referenceStatus: data.reference_status || "provisional",
    baseType: data.base_type || "individual",
  });
}

export function mountFitAnalyzer(root, { catalog, showMessage, canEdit }) {
  const persistenceEnabled = catalog?.persistence_enabled === true || catalog?.source === "rpc";
  const allowEdit = canEdit != null ? !!canEdit : can("products", "edit");
  const qaMode = catalog?.source === "local_seed" || catalog?.persistence_enabled === false;
  const canPersist = allowEdit && persistenceEnabled && !qaMode;

  const state = {
    product: null,
    thumbUrl: null,
    thumbLoading: false,
    searchQuery: "",
    searchFilter: "all", // all | sin_tabla | con_tabla
    searchResults: [],
    searching: false,
    familyCode: "",
    shoeType: null, // null | abierto | cerrado — obligatorio explícito
    baseType: "individual",
    methodCode: "plantilla_interna",
    nominalSystem: "UNKNOWN",
    manufacturer: "",
    supplier: "",
    rows: [{ size_label: "", measure_text: "" }],
    lastResult: null,
    decisionProfile: "",
    decisionNotes: "",
    decisionMode: "accept",
    savedAnalysisId: null,
    replaceReason: "",
  };

  const families = (catalog.families || []).filter((f) => f.analyzer_enabled);
  const methods = catalog.methods || [];

  const form = el("div", { className: "fit-analyzer" });
  const searchBox = el("div", { className: "fit-search" });
  const productCard = el("div", { className: "fit-product-card" });
  const typeBox = el("div", { className: "fit-type-select" });
  const rowsBox = el("div", { className: "fit-rows" });
  const resultBox = el("div", { className: "fit-result", id: "fit-result" });
  const massAssignHost = el("div");

  function familyHasRefs(familyCode, shoeType) {
    if (!familyCode || !shoeType) return false;
    const engineCatalog = buildEngineCatalog(catalog, {
      familyCode,
      shoeType,
      methodCode: state.methodCode,
    });
    return !!engineCatalog.familyHasEnoughRefs && engineCatalog.methodCompatible;
  }

  function resetAnalysisFields({ keepProduct = true } = {}) {
    if (!keepProduct) {
      state.product = null;
      state.thumbUrl = null;
      state.thumbLoading = false;
      state.familyCode = "";
    }
    state.shoeType = null;
    state.baseType = "individual";
    state.rows = [{ size_label: "", measure_text: "" }];
    state.lastResult = null;
    state.decisionProfile = "";
    state.decisionNotes = "";
    state.decisionMode = "accept";
    state.savedAnalysisId = null;
    state.replaceReason = "";
    state.nominalSystem = "UNKNOWN";
  }

  function applyFamilyFromProduct(product) {
    const assignedFamily = product?.fit_family_code || null;
    if (assignedFamily && families.some((f) => f.code === assignedFamily)) {
      state.familyCode = assignedFamily;
    } else {
      // Sin familia inequívoca: no asumir femenino automáticamente.
      state.familyCode = "";
    }
  }

  function selectProduct(product) {
    resetAnalysisFields({ keepProduct: false });
    state.product = product;
    state.thumbUrl = product?.thumb_url || null;
    state.thumbLoading = !state.thumbUrl && !!product?.id && !String(product.id).startsWith("qa-");
    applyFamilyFromProduct(product);
    const sizes = sizesOf(product);
    state.rows = [{ size_label: sizes[0] || "", measure_text: "" }];
    paintAll();

    if (!product?.id || String(product.id).startsWith("qa-")) {
      state.thumbLoading = false;
      paintProductCard();
      return;
    }

    fetchProductThumbUrl(product.id)
      .then((url) => {
        if (state.product?.id !== product.id) return;
        state.thumbUrl = url || null;
        state.thumbLoading = false;
        paintProductCard();
      })
      .catch(() => {
        if (state.product?.id !== product.id) return;
        state.thumbUrl = null;
        state.thumbLoading = false;
        paintProductCard();
      });

    getProductFit(product.id)
      .then((detail) => {
        if (state.product?.id !== product.id) return;
        const family = detail?.assignment?.family_code || null;
        const profile = detail?.assignment?.profile_code || product.fit_profile_code;
        state.product = {
          ...state.product,
          fit_family_code: family,
          fit_profile_code: profile || null,
          fit_numbering_policy: detail?.assignment?.numbering_policy || product.fit_numbering_policy,
          commercial_sizes: detail?.commercial_sizes || product.commercial_sizes,
        };
        applyFamilyFromProduct(state.product);
        const nextSizes = sizesOf(state.product);
        if (nextSizes.length && !state.rows[0]?.size_label) {
          state.rows[0].size_label = nextSizes[0];
        }
        paintProductCard();
        renderRows();
        recompute();
      })
      .catch(() => {});
  }

  /** Carga un caso de negocio solo para la sección técnica de QA. */
  function applyQaCase(c) {
    state.shoeType = c.shoe_type || "cerrado";
    state.baseType = c.base_type || "individual";
    if (!state.familyCode && familyHasRefs("femenino", state.shoeType)) {
      state.familyCode = "femenino";
    }
    state.rows = [
      {
        size_label: String(c.size_label),
        measure_text: String(c.measure_cm).replace(".", ","),
      },
    ];
    state.decisionMode = "accept";
    state.decisionProfile = "";
    paintAll();
  }

  function clearProduct() {
    resetAnalysisFields({ keepProduct: false });
    paintAll();
  }

  function collectMeasurements() {
    const out = [];
    const errors = [];
    for (const row of state.rows) {
      const label = String(row.size_label || "").trim();
      if (!label && !String(row.measure_text || "").trim()) continue;
      const parsed = parseCm(row.measure_text);
      if (!label) errors.push("Hay una fila sin talle.");
      else if (!parsed.ok || parsed.value == null) errors.push(`Medida inválida en talle ${label}.`);
      else out.push({ size_label: label, measure_cm: parsed.value });
    }
    return { out, errors };
  }

  function recompute() {
    if (!state.shoeType) {
      state.lastResult = null;
      paintResult(null);
      return;
    }
    if (state.familyCode && !familyHasRefs(state.familyCode, state.shoeType)) {
      state.lastResult = {
        ok: false,
        error: `La familia «${state.familyCode}» no tiene referencias dimensionales V2.2 para ${state.shoeType}. No se usan tablas de otra familia.`,
        warnings: ["familia_sin_referencias"],
        rows: [],
      };
      paintResult(state.lastResult);
      return;
    }
    if (!state.familyCode) {
      // Sin familia inequívoca: permitir solo si hay producto y el usuario eligió familia
      if (state.product) {
        state.lastResult = null;
        paintResult(null, "Indicá la familia de calce del producto para clasificar.");
        return;
      }
      // Modo exploratorio sin producto: default femenino solo si hay refs
      if (!familyHasRefs("femenino", state.shoeType)) {
        state.lastResult = {
          ok: false,
          error: "Sin familia con referencias dimensionales para clasificar.",
          warnings: ["familia_sin_referencias"],
          rows: [],
        };
        paintResult(state.lastResult);
        return;
      }
    }

    const familyCode = state.familyCode || "femenino";
    const { out, errors } = collectMeasurements();
    if (errors.length) {
      state.lastResult = null;
      paintResult(null, errors[0]);
      return;
    }
    if (!out.length) {
      state.lastResult = null;
      paintResult(null, "Ingresá talle y medida útil.");
      return;
    }

    const engineCatalog = buildEngineCatalog(catalog, {
      familyCode,
      shoeType: state.shoeType,
      methodCode: state.methodCode,
    });
    const result = analyzeFit(
      {
        familyCode,
        shoeType: state.shoeType,
        baseType: state.baseType,
        methodCode: state.methodCode,
        nominalSystem: state.nominalSystem,
        measurements: out,
      },
      engineCatalog
    );
    state.lastResult = result;
    state.savedAnalysisId = null;
    if (result.auto_profile_code && state.decisionMode === "accept") {
      state.decisionProfile = result.auto_profile_code;
    } else if (!result.auto_profile_code) {
      state.decisionMode = "manual";
      state.decisionProfile = "";
    }
    paintResult(result);
  }

  function paintSearch() {
    searchBox.replaceChildren();
    searchBox.appendChild(el("h3", { text: "1. Buscar y seleccionar producto" }));
    searchBox.appendChild(
      el("p", {
        className: "fit-muted",
        text: "Solo calzado. La tabla FYL se detecta por product_fit_assignments (no por size_chart_id de ML).",
      })
    );

    const query = el("input", {
      type: "search",
      placeholder: "Nombre, código o SKU",
      value: state.searchQuery,
      autocomplete: "off",
      onInput: (e) => {
        state.searchQuery = e.target.value;
      },
    });
    const searchBtn = el("button", {
      type: "button",
      className: "btn-primary",
      text: state.searching ? "Buscando…" : "Buscar",
      disabled: state.searching,
      onClick: () => runSearch(),
    });
    query.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runSearch();
      }
    });

    const filters = el("div", { className: "fit-inline" });
    for (const [value, label] of [
      ["all", "Todos"],
      ["sin_tabla", "Sin tabla"],
      ["con_tabla", "Con tabla"],
    ]) {
      filters.appendChild(
        el("label", { className: "fit-radio" }, [
          el("input", {
            type: "radio",
            name: "fit-search-filter",
            checked: state.searchFilter === value,
            onChange: () => {
              state.searchFilter = value;
              paintSearchResults();
            },
          }),
          el("span", { text: label }),
        ])
      );
    }

    searchBox.append(
      el("div", { className: "list-toolbar" }, [query, searchBtn]),
      filters,
      el("div", { className: "fit-product-results", id: "fit-search-results" })
    );
    paintSearchResults();
  }

  function filteredResults() {
    let list = (state.searchResults || []).filter((p) => isFootwearCategory(p.category));
    if (state.searchFilter === "sin_tabla") list = list.filter((p) => !productHasFylTable(p));
    if (state.searchFilter === "con_tabla") list = list.filter((p) => productHasFylTable(p));
    return list;
  }

  function paintSearchResults() {
    const host = searchBox.querySelector("#fit-search-results");
    if (!host) return;
    host.replaceChildren();
    const list = filteredResults();
    if (!state.searchQuery.trim() && !list.length) {
      host.appendChild(
        el("p", {
          className: "fit-muted",
          text: qaMode
            ? "QA: buscá p. ej. «sandalia» o «zapato» para ver ejemplos locales."
            : "Escribí nombre, código o SKU y buscá.",
        })
      );
      return;
    }
    if (!list.length) {
      host.appendChild(el("p", { className: "fit-muted", text: "Sin resultados de calzado para este filtro." }));
      return;
    }
    for (const item of list) {
      const hasTable = productHasFylTable(item);
      const sizes = sizesOf(item).join(", ") || "sin talles";
      const meta = el("span", {});
      meta.append(
        el("strong", { text: item.name || item.handle || item.id }),
        el("small", {
          text: [
            item.handle || item.id,
            `talles: ${sizes}`,
            hasTable
              ? `tabla FYL: ${PROFILE_META[item.fit_profile_code]?.table_name || item.fit_profile_code}`
              : "Sin tabla asignada",
            item.size_chart_id ? "tiene guía ML (independiente)" : null,
          ]
            .filter(Boolean)
            .join(" · "),
        })
      );
      const btn = el("button", {
        type: "button",
        className: "fit-product-option",
        onClick: () => selectProduct(item),
      });
      btn.appendChild(meta);
      host.appendChild(btn);
    }
  }

  async function runSearch() {
    const q = state.searchQuery.trim();
    if (!q) {
      showMessage("Ingresá un nombre, código o SKU.", "error");
      return;
    }
    state.searching = true;
    paintSearch();
    try {
      if (qaMode) {
        const like = q.toLowerCase();
        state.searchResults = QA_SAMPLE_PRODUCTS.filter(
          (p) =>
            String(p.name).toLowerCase().includes(like) ||
            String(p.handle).toLowerCase().includes(like) ||
            (p.skus || []).some((s) => String(s).toLowerCase().includes(like))
        );
      } else {
        const rows = (await searchProductsForFit(q, 40)) || [];
        state.searchResults = rows.filter((p) => isFootwearCategory(p.category));
      }
      paintSearch();
    } catch (error) {
      state.searchResults = [];
      showMessage(fitErrorMessage(error), "error");
      paintSearch();
    } finally {
      state.searching = false;
      paintSearch();
    }
  }

  function paintProductCard() {
    productCard.replaceChildren();
    productCard.appendChild(el("h3", { text: "2. Producto seleccionado" }));
    if (!state.product) {
      productCard.appendChild(
        el("p", {
          className: "fit-muted",
          text: "Ningún producto seleccionado. Podés medir en modo exploratorio (sin asignar) más abajo.",
        })
      );
      return;
    }
    const p = state.product;
    const hasTable = productHasFylTable(p);
    const card = el("div", { className: "fit-card" });

    const thumb = state.thumbUrl
      ? el("img", {
          src: state.thumbUrl,
          alt: p.name || "Producto",
          className: "fit-thumb",
          width: 88,
          height: 110,
          loading: "lazy",
        })
      : el("div", {
          className: "fit-thumb fit-thumb-empty",
          text: state.thumbLoading ? "Cargando…" : "Sin foto",
        });

    const meta = el("div", { className: "fit-product-meta" }, [
      el("strong", { text: p.name || p.handle }),
      el("p", {
        className: "fit-muted",
        text: [
          p.handle || p.id,
          `talles: ${sizesOf(p).join(", ") || "—"}`,
          hasTable
            ? `Tabla FYL actual: ${PROFILE_META[p.fit_profile_code]?.table_name || p.fit_profile_code}`
            : "Sin tabla asignada",
          p.size_chart_id ? "Guía ML presente (no es tabla FYL)" : null,
        ]
          .filter(Boolean)
          .join(" · "),
      }),
    ]);

    card.appendChild(el("div", { className: "fit-product-row" }, [thumb, meta]));

    const famSelect = el("select", {
      onChange: (e) => {
        state.familyCode = e.target.value;
        recompute();
        paintProductCard();
      },
    });
    famSelect.appendChild(el("option", { value: "", text: "Elegí familia de calce" }));
    for (const f of families) {
      famSelect.appendChild(
        el("option", {
          value: f.code,
          text: f.name,
          selected: f.code === state.familyCode,
        })
      );
    }
    card.appendChild(el("label", {}, [el("span", { text: "Familia de calce" }), famSelect]));
    if (state.familyCode && state.shoeType && !familyHasRefs(state.familyCode, state.shoeType)) {
      card.appendChild(
        el("div", {
          className: "fit-banner",
          text: "Esta familia no tiene referencias dimensionales V2.2. No se usarán tablas de otra familia.",
        })
      );
    }
    card.appendChild(
      el("button", {
        type: "button",
        text: "Quitar producto",
        onClick: clearProduct,
      })
    );
    productCard.appendChild(card);
  }

  function paintTypeSelect() {
    typeBox.replaceChildren();
    typeBox.appendChild(el("h3", { text: "3. Tipo de calzado" }));
    typeBox.appendChild(
      el("p", {
        className: "fit-muted",
        text: "Selección obligatoria en cada análisis. Sin elegir, no se clasifica ni se asigna.",
      })
    );
    const row = el("div", { className: "fit-inline" });
    for (const [value, label] of [
      ["cerrado", "Cerrado"],
      ["abierto", "Abierto"],
    ]) {
      const btn = el("button", {
        type: "button",
        className: state.shoeType === value ? "btn-primary" : "btn",
        text: label,
        onClick: () => {
          state.shoeType = value;
          paintTypeSelect();
          recompute();
        },
      });
      row.appendChild(btn);
    }
    typeBox.appendChild(row);

    const baseSelect = el("select", {
      onChange: (e) => {
        state.baseType = e.target.value;
        recompute();
      },
    });
    baseSelect.append(
      el("option", { value: "individual", text: "Individual", selected: state.baseType === "individual" }),
      el("option", { value: "compartida", text: "Compartida", selected: state.baseType === "compartida" })
    );
    typeBox.appendChild(el("label", {}, [el("span", { text: "Base" }), baseSelect]));
  }

  function renderRows() {
    rowsBox.replaceChildren();
    const sizes = sizesOf(state.product);
    state.rows.forEach((row, idx) => {
      const sizeField = sizes.length
        ? (() => {
            const sel = el("select", {
              onChange: (e) => {
                state.rows[idx].size_label = e.target.value;
                recompute();
              },
            });
            sel.appendChild(el("option", { value: "", text: "Elegí talle" }));
            for (const s of sizes) {
              sel.appendChild(
                el("option", { value: s, text: s, selected: row.size_label === s })
              );
            }
            if (row.size_label && !sizes.includes(row.size_label)) {
              sel.appendChild(
                el("option", { value: row.size_label, text: row.size_label, selected: true })
              );
            }
            return sel;
          })()
        : el("input", {
            type: "text",
            value: row.size_label,
            placeholder: "37 o 37/38",
            onInput: (e) => {
              state.rows[idx].size_label = e.target.value;
              recompute();
            },
          });

      rowsBox.appendChild(
        el("div", { className: "fit-row" }, [
          el("label", {}, [el("span", { text: "Talle original" }), sizeField]),
          el("label", {}, [
            el("span", { text: "Longitud útil (cm)" }),
            el("input", {
              type: "text",
              inputMode: "decimal",
              value: row.measure_text,
              placeholder: "24,0",
              onInput: (e) => {
                state.rows[idx].measure_text = e.target.value;
                recompute();
              },
            }),
          ]),
          el("button", {
            type: "button",
            className: "btn-danger",
            text: "Quitar",
            disabled: state.rows.length <= 1,
            onClick: () => {
              if (state.rows.length <= 1) return;
              state.rows.splice(idx, 1);
              renderRows();
              recompute();
            },
          }),
        ])
      );
    });
  }

  function confirmedProfile(result) {
    if (!result?.ok) return "";
    if (state.decisionMode === "accept" && result.auto_profile_code) return result.auto_profile_code;
    return state.decisionProfile || "";
  }

  function paintResult(result, hint = null) {
    resultBox.replaceChildren();
    if (!state.shoeType) {
      resultBox.appendChild(
        el("p", { className: "fit-muted", text: hint || "Elegí Abierto o Cerrado para clasificar." })
      );
      return;
    }
    if (hint && !result) {
      resultBox.appendChild(el("p", { className: "fit-muted", text: hint }));
      return;
    }
    if (!result) {
      resultBox.appendChild(el("p", { className: "fit-muted", text: "Ingresá mediciones." }));
      return;
    }
    if (!result.ok) {
      resultBox.appendChild(el("div", { className: "fit-warn", text: result.error || "No se pudo analizar." }));
      return;
    }

    const hasReview = result.rows.some((r) => r.row_status === "fuera_de_rango") || !result.auto_profile_code;
    const hasNearLimit = result.rows.some((r) => r.near_limit && r.profile_code);
    const offset = result.auto_profile_code != null ? PROFILE_OFFSETS[result.auto_profile_code] : null;

    const headline = result.auto_profile_code
      ? `Tabla sugerida: ${result.auto_profile_code} — ${PROFILE_META[result.auto_profile_code].table_name || result.auto_profile_label}`
      : state.baseType === "compartida"
        ? "Base compartida: clasificá manualmente"
        : "REVIEW — clasificación manual";

    resultBox.append(
      el("div", { className: "fit-headline", text: headline }),
      el("div", {
        className: "fit-meta",
        text: [
          result.auto_profile_code ? PROFILE_META[result.auto_profile_code].interpretation : null,
          offset != null ? `Equivalencia dimensional: ${offset > 0 ? `+${offset}` : String(offset)}` : null,
          hasNearLimit && !hasReview ? "Aviso: cerca del límite" : null,
          hasReview ? "Estado: REVIEW" : "Estado: sugerencia automática",
        ]
          .filter(Boolean)
          .join(" · "),
      })
    );

    const table = el("table", { className: "fit-table" }, [
      el("thead", {}, [
        el("tr", {}, ["Talle", "Medida útil", "Ref.", "Δ", "Perfil"].map((t) => el("th", { text: t }))),
      ]),
    ]);
    const body = el("tbody");
    for (const row of result.rows) {
      const profileCell = row.profile_code
        ? `${row.profile_code}${row.near_limit ? " (límite)" : ""}`
        : row.row_status === "fuera_de_rango"
          ? "REVIEW"
          : "—";
      body.appendChild(
        el("tr", {}, [
          el("td", { text: row.size_label }),
          el("td", { text: formatCm(row.measure_cm) }),
          el("td", { text: row.ref_cm != null ? formatCm(row.ref_cm) : "—" }),
          el("td", { text: row.dev_cm != null ? formatCm(row.dev_cm) : "—" }),
          el("td", { text: profileCell }),
        ])
      );
    }
    table.appendChild(body);
    resultBox.appendChild(table);

    const hard = (result.warnings || []).filter(
      (w) =>
        w.startsWith("fuera_de_rango") ||
        w.startsWith("candidato_exterior") ||
        w.startsWith("inconsistencia") ||
        w.startsWith("desvio_extremo") ||
        w.startsWith("discrepancia") ||
        w === "base_compartida_manual" ||
        w === "metodo_incompatible" ||
        w === "familia_sin_referencias"
    );
    const soft = (result.warnings || []).filter((w) => w.startsWith("cerca_limite"));
    if (hard.length) {
      resultBox.appendChild(
        el("ul", { className: "fit-warnings" }, hard.map((w) => el("li", { text: warnLabel(w) })))
      );
    }
    if (soft.length) {
      resultBox.appendChild(
        el("ul", { className: "fit-muted" }, soft.map((w) => el("li", { text: warnLabel(w) })))
      );
    }

    const decision = el("div", { className: "fit-decision" }, [
      el("h3", { text: "Confirmación de tabla" }),
      el("div", { className: "fit-inline" }, [
        el("label", { className: "fit-radio" }, [
          el("input", {
            type: "radio",
            name: "dec-mode",
            checked: state.decisionMode === "accept",
            disabled: !result.auto_profile_code,
            onChange: () => {
              state.decisionMode = "accept";
              state.decisionProfile = result.auto_profile_code || "";
              paintResult(result);
            },
          }),
          el("span", { text: "Aceptar sugerencia" }),
        ]),
        el("label", { className: "fit-radio" }, [
          el("input", {
            type: "radio",
            name: "dec-mode",
            checked: state.decisionMode === "manual",
            onChange: () => {
              state.decisionMode = "manual";
              paintResult(result);
            },
          }),
          el("span", { text: "Elegir otra tabla" }),
        ]),
      ]),
    ]);

    if (state.decisionMode === "manual" || !result.auto_profile_code) {
      const select = el("select", {
        onChange: (e) => {
          state.decisionProfile = e.target.value;
        },
      });
      select.appendChild(el("option", { value: "", text: "Elegí tabla A–D" }));
      for (const code of ["A", "B", "C", "D"]) {
        select.appendChild(
          el("option", {
            value: code,
            text: PROFILE_META[code].table_name || code,
            selected: state.decisionProfile === code,
          })
        );
      }
      decision.appendChild(el("label", {}, [el("span", { text: "Tabla final" }), select]));
    }

    const profile = confirmedProfile(result);
    const needsReplace =
      state.product &&
      productHasFylTable(state.product) &&
      profile &&
      state.product.fit_profile_code !== profile;

    if (needsReplace) {
      decision.appendChild(
        el("div", {
          className: "fit-banner",
          text: `Reemplazo: tabla actual ${state.product.fit_profile_code} → nueva ${profile}. Indicá el motivo.`,
        })
      );
      decision.appendChild(
        el("label", {}, [
          el("span", { text: "Motivo del reemplazo" }),
          el("textarea", {
            rows: 2,
            value: state.replaceReason,
            onInput: (e) => {
              state.replaceReason = e.target.value;
            },
          }),
        ])
      );
    }

    decision.appendChild(
      el("label", {}, [
        el("span", { text: "Notas (opcional)" }),
        el("textarea", {
          rows: 2,
          value: state.decisionNotes,
          onInput: (e) => {
            state.decisionNotes = e.target.value;
          },
        }),
      ])
    );

    const canAssign =
      !!state.product &&
      !!state.shoeType &&
      !!profile &&
      !!state.familyCode &&
      familyHasRefs(state.familyCode, state.shoeType) &&
      state.baseType !== "compartida";

    const localSim = qaMode || !canPersist;
    const assignBtn = el("button", {
      type: "button",
      className: "btn-primary",
      text: localSim
        ? "Asignar tabla al producto (simulación local)"
        : "Asignar tabla al producto",
      // En QA/local se permite el flujo completo en memoria; no escribe a producción.
      disabled: !canAssign || (!localSim && (!canPersist || !allowEdit)),
      onClick: () => assignToProduct(result),
    });
    decision.appendChild(assignBtn);

    if (!state.product) {
      decision.appendChild(
        el("p", {
          className: "fit-muted",
          text: "Modo exploratorio: seleccioná un producto arriba para asignar la tabla.",
        })
      );
    } else if (state.baseType === "compartida") {
      decision.appendChild(
        el("p", {
          className: "fit-muted",
          text: "Base compartida: no hay asignación automática; clasificá a mano en Asignación si corresponde.",
        })
      );
    }

    if (localSim) {
      decision.appendChild(
        el("div", {
          className: "fit-banner",
          text: "QA / local: podés probar «Asignar» acá. Actualiza solo esta pantalla; no escribe en producción.",
        })
      );
    }

    resultBox.appendChild(decision);

    resultBox.appendChild(
      el("details", { className: "fit-advanced" }, [
        el("summary", { text: "Detalle técnico" }),
        el("div", { className: "fit-advanced-body" }, [
          el("p", {
            className: "fit-muted",
            text: [
              result.engine_id,
              `refs: ${result.reference_status}`,
              "keep_original",
              "flag comercial off",
            ].join(" · "),
          }),
          el(
            "table",
            { className: "fit-table" },
            [
              el("thead", {}, [
                el("tr", {}, ["Talle", "Origen ref.", "Estado"].map((t) => el("th", { text: t }))),
              ]),
              el(
                "tbody",
                {},
                result.rows.map((row) =>
                  el("tr", {}, [
                    el("td", { text: row.size_label }),
                    el("td", { text: formatOriginLabel(row.ref_origin) }),
                    el("td", { text: row.row_status }),
                  ])
                )
              ),
            ]
          ),
        ]),
      ])
    );
  }

  function applyLocalAssignment(profile) {
    const prev = state.product.fit_profile_code || null;
    state.product = {
      ...state.product,
      fit_profile_code: profile,
      fit_family_code: state.familyCode,
      fit_numbering_policy: "keep_original",
      fit_suggested_shift: 0,
    };
    // Mantener coherente el resultado de búsqueda en memoria (filtros Sin/Con tabla).
    const idx = state.searchResults.findIndex((p) => p.id === state.product.id);
    if (idx >= 0) {
      state.searchResults[idx] = {
        ...state.searchResults[idx],
        fit_profile_code: profile,
        fit_family_code: state.familyCode,
        fit_numbering_policy: "keep_original",
      };
    }
    const sample = QA_SAMPLE_PRODUCTS.find((p) => p.id === state.product.id);
    if (sample) {
      sample.fit_profile_code = profile;
      sample.fit_family_code = state.familyCode;
      sample.fit_numbering_policy = "keep_original";
    }
    showMessage(
      prev && prev !== profile
        ? `Simulación local: reemplazo ${prev} → ${PROFILE_META[profile].table_name || profile} en ${state.product.name || state.product.handle}. Sin escritura a producción.`
        : `Simulación local: tabla ${PROFILE_META[profile].table_name || profile} asignada a ${state.product.name || state.product.handle}. Sin escritura a producción.`
    );
    paintSearch();
    paintProductCard();
  }

  async function assignToProduct(result) {
    const profile = confirmedProfile(result);
    if (!state.product?.id || !profile || !state.familyCode || !state.shoeType) {
      showMessage("Faltan producto, tipo, familia o tabla confirmada.", "error");
      return;
    }
    const needsReplace =
      productHasFylTable(state.product) && state.product.fit_profile_code !== profile;
    if (needsReplace && !state.replaceReason.trim()) {
      showMessage("Indicá el motivo del reemplazo de tabla.", "error");
      return;
    }

    // QA / local: misma UX de asignación, solo en memoria (nunca RPC de escritura).
    if (!canPersist) {
      applyLocalAssignment(profile);
      paintResult(result);
      return;
    }

    try {
      const { out, errors } = collectMeasurements();
      if (errors.length || !out.length) {
        showMessage(errors[0] || "Mediciones incompletas", "error");
        return;
      }
      const analysisPayload = {
        family_code: state.familyCode,
        shoe_type: state.shoeType,
        base_type: state.baseType,
        method_code: state.methodCode,
        manufacturer: state.manufacturer || null,
        supplier: state.supplier || null,
        reference_status: result.reference_status,
        engine_id: result.engine_id,
        auto_profile_code: result.auto_profile_code,
        auto_suggested_shift: result.auto_suggested_shift,
        auto_aggregate_dev_cm: result.aggregate_dev_cm,
        auto_warnings: result.warnings || [],
        auto_result: result,
        measurements: result.rows.map((r) => ({
          position: r.position,
          size_label: r.size_label,
          measure_cm: r.measure_cm,
          is_double: r.is_double,
          ref_cm: r.ref_cm,
          ref_origin: r.ref_origin,
          dev_cm: r.dev_cm,
          row_status: r.row_status,
          profile_code: r.profile_code,
        })),
        decision_profile_code: profile,
        decision_shift: 0,
        decision_source:
          state.decisionMode === "accept" && profile === result.auto_profile_code
            ? "accepted_auto"
            : "manual",
        decision_notes: state.decisionNotes || null,
      };
      const saved = await saveSizeAnalysis(analysisPayload);
      state.savedAnalysisId = saved.id;

      const response = await assignProductFit({
        product_ids: [state.product.id],
        analysis_id: saved.id,
        family_code: state.familyCode,
        profile_code: profile,
        numbering_policy: "keep_original",
        suggested_shift: 0,
        reference_status: result.reference_status || "provisional",
        base_type: state.baseType,
        source: "analysis",
        allow_overwrite: needsReplace || !!state.product.fit_profile_code,
        reason: needsReplace
          ? state.replaceReason.trim()
          : state.decisionNotes || "Asignación desde analizador operativo V2.2",
      });

      if (!response || (response.ok || 0) < 1) {
        showMessage(
          `No se asignó la tabla (${response?.skipped || 0} omitida(s), ${response?.incompatible || 0} incompatible(s)).`,
          "error"
        );
        return;
      }

      state.product = {
        ...state.product,
        fit_profile_code: profile,
        fit_numbering_policy: "keep_original",
        fit_suggested_shift: 0,
      };
      showMessage(
        `Tabla ${PROFILE_META[profile].table_name || profile} asignada a ${state.product.name || state.product.handle}. Numeración original conservada.`
      );
      paintProductCard();
      paintResult(result);
    } catch (error) {
      showMessage(fitErrorMessage(error), "error");
    }
  }

  // Opciones avanzadas
  const familySelectAdv = el("select", {
    onChange: (e) => {
      state.familyCode = e.target.value;
      recompute();
      paintProductCard();
    },
  });
  familySelectAdv.appendChild(el("option", { value: "", text: "Según producto / vacío" }));
  for (const f of families) {
    familySelectAdv.appendChild(el("option", { value: f.code, text: f.name }));
  }

  const methodSelect = el("select", {
    onChange: (e) => {
      state.methodCode = e.target.value;
      recompute();
    },
  });
  for (const m of methods) {
    methodSelect.appendChild(
      el("option", { value: m.code, text: `${m.name} (${m.status})`, selected: m.code === state.methodCode })
    );
  }

  const nominalSelect = el("select", {
    onChange: (e) => {
      state.nominalSystem = e.target.value;
      recompute();
    },
  });
  for (const sys of Object.values(NOMINAL_SYSTEMS)) {
    nominalSelect.appendChild(el("option", { value: sys.code, text: sys.label }));
  }

  const advanced = el("details", { className: "fit-advanced" }, [
    el("summary", { text: "Opciones avanzadas" }),
    el("div", { className: "fit-advanced-body" }, [
      el("label", {}, [el("span", { text: "Familia (si no viene del producto)" }), familySelectAdv]),
      el("label", {}, [
        el("span", { text: "Numeración nominal internacional (opcional)" }),
        nominalSelect,
      ]),
      el("label", {}, [el("span", { text: "Método de medición" }), methodSelect]),
      el("p", {
        className: "fit-muted",
        text: "La asignación masiva a varios productos sigue en la sección inferior (herramienta separada).",
      }),
    ]),
  ]);

  function paintAll() {
    paintSearch();
    paintProductCard();
    paintTypeSelect();
    renderRows();
    familySelectAdv.value = state.familyCode || "";
    recompute();
  }

  form.append(
    el("p", {
      className: "fit-lead",
      text: "Buscá el producto, elegí abierto/cerrado, medí y asigná la tabla FYL. Se conserva la numeración de fábrica.",
    }),
    searchBox,
    productCard,
    typeBox,
    el("div", { className: "fit-rows-head" }, [
      el("h3", { text: "4. Mediciones" }),
      el("button", {
        type: "button",
        text: "+ Agregar talle",
        onClick: () => {
          state.rows.push({ size_label: "", measure_text: "" });
          renderRows();
        },
      }),
    ]),
    rowsBox,
    el("h3", { className: "fit-result-title", text: "5. Resultado y asignación" }),
    resultBox,
    advanced,
    el("details", { className: "fit-advanced" }, [
      el("summary", { text: "Asignación masiva / otros productos (herramienta separada)" }),
      massAssignHost,
    ])
  );

  if (qaMode || !persistenceEnabled) {
    form.prepend(
      el("div", {
        className: "fit-banner",
        text: "Modo local / QA: cálculo activo; guardado y asignación a producción deshabilitados a propósito.",
      })
    );
  }

  root.replaceChildren(form);
  mountFitAssignPanel(massAssignHost, {
    showMessage,
    allowEdit: canPersist,
    familyCode: state.familyCode,
    baseType: state.baseType,
  });
  paintAll();

  return {
    openAssignForAnalysis: (analysis) =>
      openFitAssignForAnalysis(massAssignHost, analysis, { showMessage, allowEdit: canPersist }),
    /** Helpers de prueba / QA (no usar en flujo operativo diario) */
    _state: state,
    selectProduct,
    applyQaCase,
    recompute,
  };
}
