// admin/fit-guide-ui.js — Flujo guiado: producto → estado → medición → calce → talles.
import {
  analyzeFit,
  buildCommercialCurve,
  PROFILE_META,
} from "./fit-analyzer-engine.js?v=m260612";
import {
  assignProductFit,
  assignProductSizeChart,
  buildEngineCatalog,
  fetchProductThumbUrl,
  fitErrorMessage,
  saveProductSizeLabels,
  saveSizeAnalysis,
  searchProductsForFit,
} from "./fit-module-api.js?v=m260612";
import { commercialCorrectionAllowed } from "./fit-rollout-flags.js?v=m260612";
import {
  getFootReference,
  getSizeChart,
  listSizeCharts,
  saveSizeChart,
} from "./size-charts-shared.js?v=m260607";
import { formatCm, parseCm, sizeChartErrorMessage } from "./size-charts-core.js?v=m260607";
import {
  buildMlChartDraft,
  chartMatchesSizes,
  compareProfileWithPreview,
  prefilterCompatibleCharts,
  previewChartForMl,
  sizeKeySet,
  sortMatchesByProfile,
} from "./fit-guide-ml-chart.js?v=m260607";
import { can } from "./auth-state.js?v=m260607";

const PENDING_SIZES_KEY = "fyl_fit_guide_pending_sizes";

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
  for (const child of children) if (child != null && child !== false) node.appendChild(child);
  return node;
}

function replaceAll(node, ...kids) {
  node.replaceChildren(...kids.filter((child) => child != null && child !== false));
}

function warnLabel(code) {
  const map = {
    base_compartida_manual: "Base compartida: clasificá a mano; no hay corrección automática.",
    familia_sin_referencias: "Esta familia aún no tiene referencias suficientes para recomendar.",
    familia_apparel: "Indumentaria fuera del analizador.",
    sin_mediciones: "Faltan mediciones.",
    metodo_incompatible: "Método incompatible con las referencias disponibles: no se compara automáticamente.",
  };
  if (map[code]) return map[code];
  if (code.startsWith("ref_extrapolada:")) return `Referencia extrapolada en talle ${code.split(":")[1]} (provisional).`;
  if (code.startsWith("sin_referencia:")) return `Sin fila de referencia para ${code.split(":")[1]}.`;
  if (code.startsWith("inconsistencia_medidas:")) {
    return `Mediciones inconsistentes (dispersión ${code.split(":")[1]} cm). Revisá.`;
  }
  if (code.startsWith("desvio_extremo")) {
    return `Desvío negativo extremo (≤ −1,75 cm): requiere revisión adicional. ${code}`;
  }
  return code;
}

/** Fila visual fábrica → comercial (comercial en negrita si difiere). */
export function appendFactoryCommercialLine(parent, factorySize, commercialSize) {
  const line = el("div", { className: "fit-eq-line" });
  line.append(document.createTextNode(`${factorySize} → `));
  const commercial = el("strong", {
    className: factorySize === commercialSize ? "fit-eq-same" : "fit-eq-commercial",
    text: String(commercialSize),
  });
  line.append(commercial);
  parent.appendChild(line);
  return line;
}

function splitFactorySizes(raw) {
  return String(raw || "")
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function profileShift(code) {
  return PROFILE_META[code]?.suggested_shift ?? 0;
}

function profileLabel(code) {
  const meta = PROFILE_META[code];
  if (!meta) return code || "—";
  return meta.table_name || `Perfil ${code} · ${meta.label}`;
}

export function mountFitGuidePanel(root, { catalog, showMessage = () => {} } = {}) {
  const allowEdit = can("products", "edit");
  const persistenceEnabled = catalog?.persistence_enabled === true || catalog?.source === "rpc";

  const state = {
    products: [],
    product: null,
    thumbUrl: null,
    chartName: null,
    familyCode: "femenino",
    shoeType: "cerrado",
    methodCode: "plantilla_interna",
    sizeLabel: "37",
    measureText: "",
    analysis: null,
    analysisId: null,
    decisionProfile: "",
    factoryCurve: "",
    wantAutoSizes: false,
    mlChart: null, // { id, name, version, isComplete, assigned, existing }
    mlBusy: false,
    mlMatches: { key: "", loading: false, items: [], error: null }, // tablas ML que ya calzan con los talles
    currentLink: null, // { chartId, preview, loading }: cómo publica ML la tabla ya asignada
  };

  const wrap = el("div", { className: "fit-guide" });
  const mlCard = el("div", { className: "fit-guide-ml", hidden: true });
  const productCard = el("div", { className: "fit-guide-product", hidden: true });
  const measureCard = el("div", { className: "fit-guide-measure", hidden: true });
  const recommendCard = el("div", { className: "fit-guide-recommend", hidden: true });
  const sizesCard = el("div", { className: "fit-guide-sizes", hidden: true });
  const results = el("div", { className: "fit-product-results" });

  const query = el("input", {
    type: "search",
    placeholder: "Nombre del producto, código o SKU",
    autocomplete: "off",
  });
  const searchButton = el("button", { type: "submit", className: "btn", text: "Buscar producto" });

  const family = el("select");
  family.append(
    ...[
      ["femenino", "Femenino"],
      ["masculino", "Masculino"],
      ["infantil", "Infantil"],
      ["bebe", "Bebé"],
    ].map(([value, text]) => el("option", { value, text, selected: value === state.familyCode }))
  );
  const shoeTypeSelect = el("select");
  shoeTypeSelect.append(
    el("option", { value: "cerrado", text: "Cerrado", selected: state.shoeType === "cerrado" }),
    el("option", { value: "abierto", text: "Abierto", selected: state.shoeType === "abierto" })
  );
  const sizeInput = el("input", {
    type: "text",
    value: state.sizeLabel,
    placeholder: "Ej. 37",
    inputMode: "decimal",
  });
  const measureInput = el("input", {
    type: "text",
    value: state.measureText,
    placeholder: "Ej. 24,0",
    inputMode: "decimal",
  });
  const analyzeButton = el("button", {
    type: "button",
    className: "btn-primary",
    text: "Actualizar análisis",
  });
  const assignButton = el("button", {
    type: "button",
    className: "btn-primary",
    text: allowEdit ? "Asignar calce recomendado" : "Sin permiso para asignar",
    disabled: !allowEdit,
  });
  const assignCheck = el("span", {
    className: "fit-assign-ok",
    text: "✓",
    title: "Calce asignado",
    role: "status",
    hidden: true,
  });
  const assignRow = el("div", { className: "fit-assign-row" }, [assignButton, assignCheck]);

  function clearAssignCheck() {
    assignCheck.hidden = true;
  }

  const factoryInput = el("textarea", {
    rows: 2,
    placeholder: "Ej.: 36, 37, 38, 39, 40, 41",
  });
  const autoSizesCheck = el("input", { type: "checkbox" });
  const sizesPreview = el("div", { className: "fit-eq-preview" });
  const openProductsButton = el("button", {
    type: "button",
    className: "btn",
    text: "Abrir producto para cargar estos talles",
  });

  async function resolveChartName(chartId) {
    if (!chartId) return null;
    try {
      const charts = await listSizeCharts();
      const found = (charts || []).find((item) => item.id === chartId);
      return found?.name || found?.title || String(chartId).slice(0, 8);
    } catch {
      return String(chartId).slice(0, 8);
    }
  }

  function paintProductCard() {
    const item = state.product;
    if (!item) {
      productCard.hidden = true;
      productCard.replaceChildren();
      measureCard.hidden = true;
      recommendCard.hidden = true;
      sizesCard.hidden = true;
      mlCard.hidden = true;
      return;
    }

    const hasChart = !!item.size_chart_id;
    const sizes = Array.isArray(item.commercial_sizes) ? item.commercial_sizes : [];
    const hasSizes = sizes.length > 0;
    const hasFit = !!item.fit_profile_code;

    const thumb = state.thumbUrl
      ? el("img", {
          className: "fit-guide-thumb",
          src: state.thumbUrl,
          alt: item.name || "Producto",
          loading: "lazy",
        })
      : el("div", { className: "fit-guide-thumb fit-guide-thumb-empty", text: "Sin foto" });

    const statusLine = (label, value) =>
      el("li", {}, [document.createTextNode(`${label}: `), el("strong", { text: value })]);

    const status = el("ul", { className: "fit-guide-status" }, [
      statusLine(
        "Tabla ML",
        hasChart ? `sí${state.chartName ? ` (${state.chartName})` : ""}` : "no tiene asignada"
      ),
      statusLine("Talles cargados", hasSizes ? sizes.join(", ") : "no tiene"),
      statusLine("Calce FYL", hasFit ? profileLabel(item.fit_profile_code) : "sin asignar"),
    ]);

    productCard.hidden = false;
    productCard.replaceChildren(
      el("div", { className: "fit-guide-product-row" }, [
        thumb,
        el("div", { className: "fit-guide-product-meta" }, [
          el("h3", { text: item.name || item.handle || item.id }),
          el("p", { className: "fit-muted", text: item.handle || item.id }),
          status,
        ]),
      ])
    );

    measureCard.hidden = false;
    sizesCard.hidden = false;
    state.wantAutoSizes = !hasSizes;
    autoSizesCheck.checked = !hasSizes;
    if (!hasSizes && !factoryInput.value.trim() && state.sizeLabel) {
      factoryInput.value = state.sizeLabel;
    }
    paintSizesSection();
  }

  function paintSizesSection() {
    const item = state.product;
    const sizes = Array.isArray(item?.commercial_sizes) ? item.commercial_sizes : [];
    const hasSizes = sizes.length > 0;
    const profile = state.decisionProfile || item?.fit_profile_code || "";
    const shift = profileShift(profile);
    const suggestsCorrection = ["A", "B"].includes(profile) && shift !== 0;
    const canApplyCorrection = commercialCorrectionAllowed() && suggestsCorrection;
    // Preview siempre muestra la sugerencia (40 → 39 en negrita); persistir corrección sigue gated.
    const previewPolicy = suggestsCorrection ? "commercial_corrected" : "keep_original";
    const persistPolicy = canApplyCorrection ? "commercial_corrected" : "keep_original";

    const factorySizes = splitFactorySizes(factoryInput.value);
    const curve = buildCommercialCurve({
      factorySizes: factorySizes.length ? factorySizes : hasSizes ? sizes : [],
      profileCode: profile || "C",
      numberingPolicy: previewPolicy,
      suggestedShift: shift,
      confirmCorrection: true,
    });

    sizesPreview.replaceChildren();
    if (!curve.rows.length) {
      sizesPreview.appendChild(
        el("p", {
          className: "fit-muted",
          text: "Ingresá la curva de fábrica para ver cómo quedarían los talles.",
        })
      );
    } else {
      const title = el("p", {
        className: "fit-muted",
        text: suggestsCorrection
          ? `Sugerencia calce chico: fábrica → comercial (comercial en negrita). Ej. 40 → ${40 + shift}. ${
              canApplyCorrection
                ? "Podés aplicar esta corrección."
                : "Solo preview: la corrección comercial sigue restringida."
            }`
          : "Sin corrimiento: comercial = fábrica.",
      });
      sizesPreview.appendChild(title);
      for (const row of curve.rows) {
        appendFactoryCommercialLine(sizesPreview, row.factory_size, row.commercial_size);
      }
    }
    sizesCard.dataset.persistPolicy = persistPolicy;

    replaceAll(
      sizesCard,
      el("h3", { text: hasSizes ? "Equivalencia de talles" : "Este producto no tiene talles cargados" }),
      hasSizes
        ? el("p", {
            className: "fit-muted",
            text: "Ya tiene talles comerciales. Si el calce es chico, la equivalencia muestra fábrica → comercial.",
          })
        : el("label", { className: "fit-radio" }, [
            autoSizesCheck,
            el("span", {
              text: "Quiero preparar los talles automáticamente según el calce recomendado",
            }),
          ]),
      el("label", {}, [
        el("span", { text: hasSizes ? "Curva de fábrica (opcional, para preview)" : "Curva de fábrica a cargar" }),
        factoryInput,
      ]),
      sizesPreview,
      !hasSizes
        ? el("p", {
            className: "fit-muted",
            text: "El módulo de calce no crea stock/variantes: te deja la lista lista y abrís Productos para guardar esos talles.",
          })
        : null,
      !hasSizes ? openProductsButton : null
    );

    openProductsButton.hidden = hasSizes || !autoSizesCheck.checked;
    factoryInput.disabled = hasSizes ? false : !autoSizesCheck.checked;
    paintMlCard();
  }

  /** Curva para la tabla ML: preview de la Guía o, si no hay, los talles ya cargados del producto. */
  function getMlCurveRows() {
    const item = state.product;
    const sizes = Array.isArray(item?.commercial_sizes) ? item.commercial_sizes : [];
    const factorySizes = splitFactorySizes(factoryInput.value);
    const profile = state.decisionProfile || item?.fit_profile_code || "";
    const shift = profileShift(profile);
    const suggestsCorrection = ["A", "B"].includes(profile) && shift !== 0;
    if (factorySizes.length) {
      return buildCommercialCurve({
        factorySizes,
        profileCode: profile || "C",
        numberingPolicy: suggestsCorrection ? "commercial_corrected" : "keep_original",
        suggestedShift: shift,
        confirmCorrection: true,
      }).rows;
    }
    return sizes.map((size) => ({ factory_size: String(size), commercial_size: String(size) }));
  }

  async function refreshChartCompleteness() {
    if (!state.mlChart?.id) return;
    const charts = await listSizeCharts();
    const found = (charts || []).find((chart) => chart.id === state.mlChart.id);
    if (found) {
      state.mlChart.name = found.name || state.mlChart.name;
      state.mlChart.isComplete = !!found.is_complete && !found.archived_at;
    }
  }

  async function assignMlChart() {
    const item = state.product;
    if (!allowEdit || !item || !state.mlChart?.id || state.mlBusy) return;
    state.mlBusy = true;
    paintMlCard();
    try {
      await refreshChartCompleteness();
      if (!state.mlChart.isComplete) {
        showMessage("La tabla sigue incompleta: completá las medidas en Tablas ML y volvé a intentar.", "error");
        return;
      }
      if (item.size_chart_id && item.size_chart_id !== state.mlChart.id) {
        const ok = window.confirm(
          "Este producto ya tiene otra tabla ML. ¿Reemplazarla por la nueva? Si ya está publicado en Mercado Libre, la guía puede cambiar."
        );
        if (!ok) return;
      }
      await assignProductSizeChart(item.id, state.mlChart.id);
      state.product = { ...item, size_chart_id: state.mlChart.id };
      state.chartName = state.mlChart.name;
      state.mlChart.assigned = true;
      showMessage("Tabla ML asignada al producto.");
      paintProductCard();
    } catch (error) {
      showMessage(sizeChartErrorMessage(error), "error");
    } finally {
      state.mlBusy = false;
      paintMlCard();
    }
  }

  /** Perfil FYL con el que se compara el corrimiento de ML (decisión de la Guía o el ya asignado). */
  function activeProfile() {
    return state.decisionProfile || state.product?.fit_profile_code || "";
  }

  /** Cómo publicaría ML una tabla (solo lectura). null si no se puede leer la referencia de pie. */
  async function previewForChart(detail, chartId) {
    try {
      const ref = await getFootReference(chartId || null);
      const allowance = ref?.chart_allowance_cm != null ? Number(ref.chart_allowance_cm) : Number(ref?.insole_to_foot_cm) || 0;
      return previewChartForMl(detail, allowance, ref?.standard || []);
    } catch {
      return null;
    }
  }

  /** Carga cómo publica ML la tabla ya asignada al producto (una vez por tabla). */
  function refreshCurrentLink() {
    const chartId = state.product?.size_chart_id || null;
    if (!chartId) {
      state.currentLink = null;
      return;
    }
    if (state.currentLink?.chartId === chartId) return;
    state.currentLink = { chartId, preview: null, loading: true };
    getSizeChart(chartId)
      .then((detail) => previewForChart(detail, chartId))
      .then((preview) => {
        if (state.currentLink?.chartId !== chartId) return;
        state.currentLink = { chartId, preview, loading: false };
        paintMlCard();
      })
      .catch(() => {
        if (state.currentLink?.chartId !== chartId) return;
        state.currentLink = { chartId, preview: null, loading: false };
        paintMlCard();
      });
  }

  /** Línea de texto con el vínculo perfil FYL ↔ corrimiento ML. */
  function linkLine(preview, profile) {
    if (!preview) return null;
    const result = compareProfileWithPreview(preview, profile);
    return el("p", {
      className: result.status === "match" || result.status === "no_profile" ? "fit-muted" : "fit-warn",
      text: `${result.status === "match" ? "✓ " : result.status === "mismatch" || result.status === "error" ? "⚠ " : ""}${result.text}`,
    });
  }

  /** Busca tablas ML completas cuyos talles coinciden exactamente con la curva (solo lectura). */
  async function refreshMlMatches(sizes) {
    const item = state.product;
    const key = `${item?.id || ""}|${state.methodCode}|${sizeKeySet(sizes).join(",")}`;
    if (!item || !sizes.length) {
      state.mlMatches = { key, loading: false, items: [], error: null };
      return;
    }
    if (state.mlMatches.key === key) return;
    state.mlMatches = { key, loading: true, items: [], error: null };
    try {
      const overview = await listSizeCharts();
      const candidates = prefilterCompatibleCharts(overview, {
        sizeCount: sizeKeySet(sizes).length,
        methodCode: state.methodCode,
      });
      const details = await Promise.all(
        candidates.map((chart) => getSizeChart(chart.id).then((detail) => ({ chart, detail })))
      );
      if (state.mlMatches.key !== key) return;
      const matching = details.filter(({ detail }) => chartMatchesSizes(detail, sizes));
      const items = await Promise.all(
        matching.map(async ({ chart, detail }) => ({
          id: chart.id,
          name: detail?.name || chart.name,
          version: detail?.version ?? chart.version,
          productsCount: Number(chart.products_count) || 0,
          preview: await previewForChart(detail, chart.id),
        }))
      );
      state.mlMatches = { key, loading: false, items, error: null };
    } catch (error) {
      if (state.mlMatches.key !== key) return;
      state.mlMatches = { key, loading: false, items: [], error: sizeChartErrorMessage(error) };
    }
    paintMlCard();
  }

  /** Elige una tabla existente (ya completa y compatible) y la asigna al producto. */
  async function assignExistingChart(match) {
    const link = match.preview ? compareProfileWithPreview(match.preview, activeProfile()) : null;
    if (link?.status === "mismatch") {
      const proceed = window.confirm(`${link.text}\n\n¿Asignar esta tabla igual?`);
      if (!proceed) return;
    }
    state.mlChart = {
      id: match.id,
      name: match.name,
      version: match.version,
      isComplete: true,
      assigned: false,
      existing: true,
    };
    await assignMlChart();
  }

  async function createMlChart() {
    const item = state.product;
    if (!allowEdit) return showMessage("No tenés permiso para crear tablas.", "error");
    if (!item || state.mlBusy) return;
    const parsed = parseCm(measureInput.value.trim());
    const measureCm = parsed.ok ? parsed.value : null;
    state.mlBusy = true;
    paintMlCard();
    try {
      let created = null;
      let lastError = null;
      for (let attempt = 1; attempt <= 3 && !created; attempt += 1) {
        const draft = buildMlChartDraft({
          productName: item.name,
          methodCode: state.methodCode,
          curveRows: getMlCurveRows(),
          measuredFactorySize: sizeInput.value.trim(),
          measureCm,
          attempt,
        });
        if (!draft.ok) {
          showMessage(draft.errors[0], "error");
          return;
        }
        try {
          const saved = await saveSizeChart({
            id: null,
            expectedVersion: null,
            payload: draft.payload,
            allowance: null,
          });
          created = { saved, draft };
        } catch (error) {
          lastError = error;
          if (!/SIZE_CHART_NAME_TAKEN/.test(String(error?.message || ""))) throw error;
        }
      }
      if (!created) throw lastError || new Error("No se pudo crear la tabla ML.");

      state.mlChart = {
        id: created.saved.id,
        name: created.draft.payload.name,
        version: created.saved.version,
        isComplete: !!created.saved.is_complete,
        assigned: false,
      };
      showMessage(
        state.mlChart.isComplete
          ? "Tabla ML creada y completa."
          : "Tabla ML creada como borrador: completá las medidas faltantes en Tablas ML."
      );
      state.mlBusy = false;
      if (state.mlChart.isComplete) await assignMlChart();
    } catch (error) {
      showMessage(sizeChartErrorMessage(error), "error");
    } finally {
      state.mlBusy = false;
      paintMlCard();
    }
  }

  function paintMlCard() {
    const item = state.product;
    if (!item) {
      mlCard.hidden = true;
      replaceAll(mlCard);
      return;
    }
    mlCard.hidden = false;
    const chart = state.mlChart;
    const curveRows = getMlCurveRows();
    const hasChart = !!item.size_chart_id;
    refreshMlMatches(curveRows.map((row) => row.commercial_size));
    refreshCurrentLink();

    const matchesBlock = (() => {
      if (!curveRows.length) return null;
      const { loading, items, error } = state.mlMatches;
      if (loading) return el("p", { className: "fit-muted", text: "Buscando tablas ML con estos talles…" });
      if (error) return el("p", { className: "fit-muted", text: `No se pudieron buscar tablas: ${error}` });
      if (!items.length) {
        return el("p", {
          className: "fit-muted",
          text: "Ninguna tabla ML completa tiene exactamente estos talles. Podés crear una abajo.",
        });
      }
      return el("div", { className: "fit-guide-ml-matches" }, [
        el("p", { className: "fit-muted" }, [
          document.createTextNode("Tablas ML que ya coinciden con los talles "),
          el("strong", { text: curveRows.map((row) => row.commercial_size).join(", ") }),
          document.createTextNode(":"),
        ]),
        ...sortMatchesByProfile(items, activeProfile()).map((match) => {
          const isCurrent = item.size_chart_id === match.id;
          return el("div", { className: "fit-ml-match" }, [
            el("div", { className: "fit-assign-row" }, [
            el("span", { className: "fit-muted" }, [
              el("strong", { text: match.name }),
              document.createTextNode(` · ${match.productsCount} producto(s)`),
            ]),
            el("button", {
              type: "button",
              className: isCurrent ? "btn" : "btn-primary",
              text: isCurrent ? "Ya asignada" : "Asignar esta tabla",
              disabled: !allowEdit || state.mlBusy || isCurrent,
              onClick: () => assignExistingChart(match),
            }),
            el("span", {
              className: "fit-assign-ok",
              text: "✓",
              title: "Tabla ML asignada",
              role: "status",
              hidden: !(isCurrent || (state.mlChart?.id === match.id && state.mlChart.assigned)),
            }),
            ]),
            linkLine(match.preview, activeProfile()),
          ]);
        }),
      ]);
    })();

    const createButton = el("button", {
      type: "button",
      className: "btn",
      text: "Crear tabla ML a partir de esta curva",
      disabled: !allowEdit || state.mlBusy || !curveRows.length,
      onClick: createMlChart,
    });
    const assignMlButton = el("button", {
      type: "button",
      className: "btn-primary",
      text: "Asignar tabla ML al producto",
      disabled: !allowEdit || state.mlBusy || !chart?.id || !!chart?.assigned,
      onClick: assignMlChart,
    });
    const assignMlCheck = el("span", {
      className: "fit-assign-ok",
      text: "✓",
      title: "Tabla ML asignada",
      role: "status",
      hidden: !chart?.assigned,
    });

    replaceAll(
      mlCard,
      el("h3", { text: "Tabla ML (Mercado Libre)" }),
      el("p", { className: "fit-muted" }, [
        document.createTextNode("Tabla actual: "),
        el("strong", {
          text: hasChart ? state.chartName || "asignada" : "no tiene asignada",
        }),
      ]),
      hasChart ? linkLine(state.currentLink?.preview, activeProfile()) : null,
      el("p", {
        className: "fit-muted",
        text: "Se crea con los talles comerciales de la curva. Solo el talle medido lleva medida; el resto queda vacío hasta completarlo. Una tabla incompleta no se puede asignar.",
      }),
      curveRows.length
        ? el("p", { className: "fit-muted" }, [
            document.createTextNode("Talles de la tabla: "),
            el("strong", { text: curveRows.map((row) => row.commercial_size).join(", ") }),
          ])
        : el("p", { className: "fit-muted", text: "Ingresá la curva de talles para poder crear la tabla." }),
      matchesBlock,
      createButton,
      chart?.id && !chart.existing
        ? el("div", { className: "fit-guide-ml-status" }, [
            el("p", { className: "fit-muted" }, [
              document.createTextNode("Tabla creada: "),
              el("strong", { text: chart.name }),
              document.createTextNode(" · "),
              el("strong", { text: chart.isComplete ? "completa" : "borrador (faltan medidas)" }),
            ]),
            !chart.isComplete
              ? el("a", {
                  href: "./size-charts.html#ml",
                  target: "_blank",
                  rel: "noopener",
                  text: "Completar medidas en Tablas ML",
                })
              : null,
            el("div", { className: "fit-assign-row" }, [assignMlButton, assignMlCheck]),
          ])
        : null
    );
  }

  function paintRecommendation() {
    const analysis = state.analysis;
    if (!analysis) {
      recommendCard.hidden = true;
      recommendCard.replaceChildren();
      return;
    }

    if (!analysis.ok) {
      recommendCard.hidden = false;
      recommendCard.replaceChildren(
        el("h3", { text: "Resultado del análisis" }),
        el("div", { className: "fit-warn", text: analysis.error || "No se pudo analizar." })
      );
      return;
    }

    const auto = analysis.auto_profile_code || "";
    if (!state.decisionProfile && auto) state.decisionProfile = auto;
    const profile = state.decisionProfile || auto;
    const meta = PROFILE_META[profile];
    const shift = meta?.suggested_shift ?? analysis.auto_suggested_shift ?? 0;

    const profileSelect = el("select");
    profileSelect.append(
      el("option", { value: "", text: "Elegí perfil" }),
      ...["A", "B", "C", "D"].map((code) =>
        el("option", {
          value: code,
          text: PROFILE_META[code].table_name || `${code} — ${PROFILE_META[code].label}`,
          selected: code === profile,
        })
      )
    );
    profileSelect.addEventListener("change", () => {
      state.decisionProfile = profileSelect.value;
      clearAssignCheck();
      paintRecommendation();
      paintMlCard();
    });

    const headline = analysis.auto_profile_code
      ? `Tabla / perfil a asignar: ${analysis.auto_profile_code} — ${analysis.auto_profile_label}`
      : "Sin recomendación automática: elegí perfil a mano";

    const table = el("table", { className: "fit-table" }, [
      el("thead", {}, [
        el("tr", {}, ["Talle", "Medida", "Ref.", "Δ cm", "Origen", "Estado"].map((t) => el("th", { text: t }))),
      ]),
    ]);
    const body = el("tbody");
    for (const row of analysis.rows || []) {
      body.appendChild(
        el("tr", {}, [
          el("td", { text: row.size_label + (row.is_double ? " (doble)" : "") }),
          el("td", { text: formatCm(row.measure_cm) }),
          el("td", { text: row.ref_cm != null ? formatCm(row.ref_cm) : "—" }),
          el("td", { text: row.dev_cm != null ? formatCm(row.dev_cm) : "—" }),
          el("td", { text: row.ref_origin || "—" }),
          el("td", { text: row.row_status || "—" }),
        ])
      );
    }
    table.appendChild(body);

    const numberingPreview = el("div", { className: "fit-preview" });
    if (analysis.numbering_preview?.length) {
      numberingPreview.appendChild(el("strong", { text: "Equivalencias sugeridas: " }));
      const list = el("div", { className: "fit-eq-preview" });
      for (const item of analysis.numbering_preview) {
        if (item.suggested) appendFactoryCommercialLine(list, item.original, item.suggested);
        else list.appendChild(el("div", { className: "fit-eq-line", text: `${item.original} (revisar)` }));
      }
      numberingPreview.appendChild(list);
    }

    recommendCard.hidden = false;
    replaceAll(
      recommendCard,
      el("h3", { text: "Análisis de calce" }),
      el("div", { className: "fit-headline", text: headline }),
      el("div", {
        className: "fit-meta",
        text: [
          analysis.aggregate_dev_cm != null ? `Desvío: ${formatCm(analysis.aggregate_dev_cm)} cm` : null,
          analysis.auto_suggested_shift != null
            ? `Corrección sugerida: ${analysis.auto_suggested_shift} talle(s)`
            : null,
          `Referencias: ${analysis.reference_status}`,
          analysis.requires_review ? "Revisión requerida" : null,
        ]
          .filter(Boolean)
          .join(" · "),
      }),
      el("div", { className: "fit-guide-reco-badge" }, [
        el("strong", {
          text: meta
            ? `Asignar: ${profile} — ${meta.label}`
            : "Elegí qué perfil / tabla de calce asignar",
        }),
        el("span", {
          className: "fit-muted",
          text:
            shift && ["A", "B"].includes(profile)
              ? ` Corrimiento ${shift}: ej. 40 → ${40 + shift} (comercial en negrita abajo).`
              : " Sin corrimiento de numeración.",
        }),
      ]),
      table,
      analysis.warnings?.length
        ? el(
            "ul",
            { className: "fit-warnings" },
            analysis.warnings.map((w) => el("li", { text: warnLabel(w) }))
          )
        : null,
      numberingPreview.childNodes.length ? numberingPreview : null,
      el("label", {}, [el("span", { text: "Perfil / tabla de calce a asignar" }), profileSelect]),
      assignRow
    );
    paintSizesSection();
  }

  async function selectProduct(item) {
    state.product = item;
    state.analysis = null;
    state.analysisId = null;
    state.decisionProfile = item.fit_profile_code || "";
    state.shoeType = "cerrado";
    shoeTypeSelect.value = state.shoeType;
    state.thumbUrl = null;
    state.chartName = null;
    state.mlChart = null;
    state.mlBusy = false;
    state.mlMatches = { key: "", loading: false, items: [], error: null };
    state.currentLink = null;
    clearAssignCheck();
    recommendCard.hidden = true;
    paintProductCard();
    results.replaceChildren();

    const [thumb, chartName] = await Promise.all([
      fetchProductThumbUrl(item.id).catch(() => null),
      resolveChartName(item.size_chart_id),
    ]);
    if (state.product?.id !== item.id) return;
    state.thumbUrl = thumb;
    state.chartName = chartName;
    paintProductCard();
  }

  async function search(event) {
    event?.preventDefault?.();
    const value = query.value.trim();
    if (!value) return showMessage("Ingresá el nombre del producto.", "error");
    searchButton.disabled = true;
    results.replaceChildren(el("div", { className: "loading", text: "Buscando…" }));
    try {
      state.products = (await searchProductsForFit(value, 20)) || [];
      results.replaceChildren();
      if (!state.products.length) {
        results.appendChild(el("div", { className: "empty-state", text: "Sin resultados." }));
        return;
      }
      for (const item of state.products) {
        const btn = el("button", {
          type: "button",
          className: "fit-product-option",
          onClick: () => selectProduct(item),
        });
        btn.append(
          el("strong", { text: item.name || item.handle || item.id }),
          el("small", {
            text: [
              item.handle || item.id,
              item.size_chart_id ? "con tabla ML" : "sin tabla ML",
              item.commercial_sizes?.length
                ? `talles: ${item.commercial_sizes.join(", ")}`
                : "sin talles",
            ].join(" · "),
          })
        );
        results.appendChild(btn);
      }
    } catch (error) {
      results.replaceChildren(el("div", { className: "message error", text: fitErrorMessage(error) }));
    } finally {
      searchButton.disabled = false;
    }
  }

  function computeAnalysis({ silent = false } = {}) {
    if (!state.product) {
      if (!silent) showMessage("Elegí un producto primero.", "error");
      return null;
    }
    state.sizeLabel = sizeInput.value.trim();
    state.measureText = measureInput.value.trim();
    state.familyCode = family.value;
    const parsedMeasure = parseCm(state.measureText);
    if (!state.sizeLabel || !parsedMeasure.ok || parsedMeasure.value == null) {
      state.analysis = null;
      state.analysisId = null;
      recommendCard.hidden = true;
      replaceAll(recommendCard);
      if (!silent) {
        if (!state.sizeLabel) showMessage("Indicá el talle medido.", "error");
        else if (!parsedMeasure.ok) showMessage(parsedMeasure.error || "Medida inválida.", "error");
        else showMessage("Indicá la medida en cm (ej. 24,0).", "error");
      }
      return null;
    }
    const measureCm = parsedMeasure.value;

    const engineCatalog = buildEngineCatalog(catalog, {
      familyCode: state.familyCode,
      shoeType: state.shoeType,
      methodCode: state.methodCode,
    });
    const analysis = analyzeFit(
      {
        familyCode: state.familyCode,
        shoeType: state.shoeType,
        baseType: "individual",
        methodCode: state.methodCode,
        measurements: [{ size_label: state.sizeLabel, measure_cm: measureCm }],
      },
      engineCatalog
    );
    state.analysis = analysis;
    state.decisionProfile = analysis.auto_profile_code || state.decisionProfile || "";
    state.analysisId = null;
    clearAssignCheck();
    paintRecommendation();
    return analysis;
  }

  async function persistAnalysis(analysis) {
    if (!persistenceEnabled || !allowEdit || !analysis?.ok || !state.product) return null;
    const profile = state.decisionProfile || analysis.auto_profile_code || "";
    try {
      const saved = await saveSizeAnalysis({
        family_code: state.familyCode,
        shoe_type: state.shoeType,
        base_type: "individual",
        method_code: state.methodCode,
        product_name: state.product.name || null,
        reference_status: analysis.reference_status,
        engine_id: analysis.engine_id,
        auto_profile_code: analysis.auto_profile_code,
        auto_suggested_shift: analysis.auto_suggested_shift,
        auto_aggregate_dev_cm: analysis.aggregate_dev_cm,
        auto_warnings: analysis.warnings || [],
        auto_result: analysis,
        measurements: (analysis.rows || []).map((row) => ({
          position: row.position,
          size_label: row.size_label,
          measure_cm: row.measure_cm,
          is_double: row.is_double,
          ref_cm: row.ref_cm,
          ref_origin: row.ref_origin,
          dev_cm: row.dev_cm,
          row_status: row.row_status,
          profile_code: row.profile_code,
        })),
        decision_profile_code: profile || null,
        decision_shift: profile ? profileShift(profile) : null,
        decision_source:
          profile && profile === analysis.auto_profile_code ? "accepted_auto" : "manual",
        decision_notes: `Guía simple · producto ${state.product.id}`,
      });
      state.analysisId = saved?.id || saved?.analysis_id || null;
      return saved;
    } catch (error) {
      console.warn("[fit-guide] no se pudo guardar análisis:", error);
      return null;
    }
  }

  async function runAnalysis() {
    analyzeButton.disabled = true;
    try {
      const analysis = computeAnalysis({ silent: false });
      if (!analysis) return;
      await persistAnalysis(analysis);
      showMessage(
        analysis.auto_profile_code
          ? `Tabla/perfil sugerido: ${profileLabel(analysis.auto_profile_code)}`
          : "No hubo recomendación automática; elegí perfil a mano.",
        analysis.auto_profile_code ? "success" : "error"
      );
    } catch (error) {
      showMessage(fitErrorMessage(error), "error");
    } finally {
      analyzeButton.disabled = false;
    }
  }

  let liveTimer = null;
  function scheduleLiveAnalysis() {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => computeAnalysis({ silent: true }), 250);
  }

  async function assignRecommended() {
    if (!allowEdit) return showMessage("No tenés permiso para asignar.", "error");
    if (!state.product) return showMessage("Elegí un producto.", "error");
    if (!state.decisionProfile) return showMessage("Elegí el perfil recomendado.", "error");

    const shift = profileShift(state.decisionProfile);
    const suggestsCorrection = ["A", "B"].includes(state.decisionProfile) && shift !== 0;
    const policy =
      commercialCorrectionAllowed() && suggestsCorrection
        ? "commercial_corrected"
        : "keep_original";

    assignButton.disabled = true;
    clearAssignCheck();
    try {
      if (state.analysis?.ok && !state.analysisId) {
        await persistAnalysis(state.analysis);
      }
      const response = await assignProductFit({
        product_ids: [state.product.id],
        analysis_id: state.analysisId || undefined,
        family_code: state.familyCode,
        profile_code: state.decisionProfile,
        numbering_policy: policy,
        suggested_shift: shift,
        reference_status: state.analysis?.reference_status || "provisional",
        base_type: "individual",
        source: state.analysisId ? "analysis" : "direct_profile",
        allow_overwrite: !!state.product.fit_profile_code,
        reason: state.product.fit_profile_code
          ? "Reasignación desde guía simplificada de calce"
          : undefined,
      });

      const factorySizes = splitFactorySizes(factoryInput.value);
      const curve = buildCommercialCurve({
        factorySizes,
        profileCode: state.decisionProfile,
        numberingPolicy: policy,
        suggestedShift: shift,
        confirmCorrection: true,
      });

      if (curve.rows.length && (autoSizesCheck.checked || state.product.commercial_sizes?.length)) {
        try {
          await saveProductSizeLabels({
            product_id: state.product.id,
            numbering_policy: policy,
            labels: curve.rows.map((row) => ({
              commercial_size: row.commercial_size,
              factory_size: row.factory_size,
              numbering_policy: policy,
            })),
          });
        } catch (labelError) {
          console.warn("[fit-guide] labels:", labelError);
        }
      }

      state.product = {
        ...state.product,
        fit_profile_code: state.decisionProfile,
        fit_numbering_policy: policy,
        fit_suggested_shift: shift,
      };
      paintProductCard();
      paintRecommendation();
      assignCheck.hidden = !(Number(response?.ok) > 0 && !Number(response?.incompatible));

      showMessage(
        `Calce asignado (${response?.ok || 0}). ${
          !state.product.commercial_sizes?.length && autoSizesCheck.checked
            ? "Revisá el preview y abrí Productos para cargar los talles comerciales."
            : ""
        }`.trim(),
        response?.incompatible ? "error" : "success"
      );
    } catch (error) {
      showMessage(fitErrorMessage(error), "error");
    } finally {
      assignButton.disabled = !allowEdit;
    }
  }

  function openProductsWithPendingSizes() {
    if (!state.product) return;
    const profile = state.decisionProfile || state.product.fit_profile_code || "C";
    const shift = profileShift(profile);
    const suggestsCorrection = ["A", "B"].includes(profile) && shift !== 0;
    const canApplyCorrection = commercialCorrectionAllowed() && suggestsCorrection;
    const policy = canApplyCorrection ? "commercial_corrected" : "keep_original";
    const curve = buildCommercialCurve({
      factorySizes: splitFactorySizes(factoryInput.value),
      profileCode: profile,
      numberingPolicy: policy,
      suggestedShift: shift,
      confirmCorrection: true,
    });
    if (!curve.rows.length) {
      return showMessage("Ingresá la curva de fábrica antes de abrir Productos.", "error");
    }

    const payload = {
      productId: state.product.id,
      productName: state.product.name || "",
      profileCode: profile,
      numberingPolicy: policy,
      rows: curve.rows,
      commercialSizes: curve.rows.map((row) => row.commercial_size),
      createdAt: Date.now(),
    };
    try {
      sessionStorage.setItem(PENDING_SIZES_KEY, JSON.stringify(payload));
    } catch {
      /* ignore quota */
    }
    window.open(`./products.html?fit_guide_product=${encodeURIComponent(state.product.id)}`, "_blank");
  }

  family.addEventListener("change", () => {
    state.familyCode = family.value;
    scheduleLiveAnalysis();
  });
  shoeTypeSelect.addEventListener("change", () => {
    state.shoeType = shoeTypeSelect.value;
    clearAssignCheck();
    scheduleLiveAnalysis();
  });
  sizeInput.addEventListener("input", () => {
    state.sizeLabel = sizeInput.value;
    scheduleLiveAnalysis();
  });
  measureInput.addEventListener("input", () => {
    state.measureText = measureInput.value;
    scheduleLiveAnalysis();
  });
  factoryInput.addEventListener("input", paintSizesSection);
  autoSizesCheck.addEventListener("change", () => {
    state.wantAutoSizes = autoSizesCheck.checked;
    paintSizesSection();
  });
  analyzeButton.addEventListener("click", runAnalysis);
  assignButton.addEventListener("click", assignRecommended);
  openProductsButton.addEventListener("click", openProductsWithPendingSizes);

  measureCard.append(
    el("h3", { text: "Medición" }),
    el("p", {
      className: "fit-muted",
      text: "Al cargar talle y medida aparece la misma tabla del analizador (ref, desvío y perfil A-D). Abierto vs cerrado (FYL V2.2: cerrado 1,0 cm / abierto 1,4 cm; clasificador racional en mm; ML no cambia todavía).",
    }),
    el("div", { className: "fit-grid" }, [
      el("label", {}, [el("span", { text: "Familia" }), family]),
      el("label", {}, [el("span", { text: "Abierto / cerrado" }), shoeTypeSelect]),
      el("label", {}, [el("span", { text: "Talle medido" }), sizeInput]),
      el("label", {}, [el("span", { text: "Medida (cm)" }), measureInput]),
    ]),
    analyzeButton
  );

  wrap.append(
    el("p", {
      className: "fit-lead",
      text: "Flujo simple: buscá el producto, revisá si tiene tabla/talles, medí, asigná el calce recomendado y prepará la curva si falta.",
    }),
    el("form", {
      onSubmit: search,
    }, [el("div", { className: "list-toolbar" }, [query, searchButton])]),
    results,
    productCard,
    measureCard,
    recommendCard,
    sizesCard,
    mlCard
  );

  root.replaceChildren(wrap);
  return { selectProduct };
}
