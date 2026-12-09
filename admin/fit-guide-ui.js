// admin/fit-guide-ui.js — Flujo guiado: producto → estado → medición → calce → talles.
import {
  analyzeFit,
  buildCommercialCurve,
  PROFILE_META,
} from "./fit-analyzer-engine.js?v=m260607";
import {
  assignProductFit,
  buildEngineCatalog,
  fetchProductThumbUrl,
  fitErrorMessage,
  saveProductSizeLabels,
  saveSizeAnalysis,
  searchProductsForFit,
} from "./fit-module-api.js?v=m260607";
import { commercialCorrectionAllowed } from "./fit-rollout-flags.js?v=m260607";
import { listSizeCharts } from "./size-charts-shared.js?v=m260607";
import { parseCm } from "./size-charts-core.js?v=m260607";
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
  for (const child of children) if (child) node.appendChild(child);
  return node;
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
  return `Perfil ${code} · ${meta.label}`;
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
  };

  const wrap = el("div", { className: "fit-guide" });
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
    text: "Calcular calce",
  });
  const assignButton = el("button", {
    type: "button",
    className: "btn-primary",
    text: allowEdit ? "Asignar calce recomendado" : "Sin permiso para asignar",
    disabled: !allowEdit,
  });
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

    const status = el("ul", { className: "fit-guide-status" }, [
      el("li", {
        text: hasChart
          ? `Tabla ML: sí${state.chartName ? ` (${state.chartName})` : ""}`
          : "Tabla ML: no tiene asignada",
      }),
      el("li", {
        text: hasSizes
          ? `Talles cargados: ${sizes.join(", ")}`
          : "Talles cargados: no tiene",
      }),
      el("li", {
        text: hasFit
          ? `Calce FYL: ${profileLabel(item.fit_profile_code)} · ${item.fit_numbering_policy || "—"}`
          : "Calce FYL: sin asignar",
      }),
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

    sizesCard.replaceChildren(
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
  }

  function paintRecommendation() {
    const analysis = state.analysis;
    if (!analysis) {
      recommendCard.hidden = true;
      recommendCard.replaceChildren();
      return;
    }

    const auto = analysis.auto_profile_code || "";
    state.decisionProfile = state.decisionProfile || auto;
    const profile = state.decisionProfile || auto;
    const meta = PROFILE_META[profile];
    const shift = meta?.suggested_shift ?? analysis.auto_suggested_shift ?? 0;

    const profileSelect = el("select");
    profileSelect.append(
      el("option", { value: "", text: "Elegí perfil" }),
      ...["A", "B", "C", "D"].map((code) =>
        el("option", {
          value: code,
          text: profileLabel(code),
          selected: code === profile,
        })
      )
    );
    profileSelect.addEventListener("change", () => {
      state.decisionProfile = profileSelect.value;
      paintSizesSection();
    });

    recommendCard.hidden = false;
    recommendCard.replaceChildren(
      el("h3", { text: "Calce recomendado" }),
      el("div", { className: "fit-guide-reco-badge" }, [
        el("strong", {
          text: meta ? `${profile} — ${meta.label}` : "Sin recomendación automática",
        }),
        el("span", {
          className: "fit-muted",
          text:
            shift && ["A", "B"].includes(profile)
              ? ` Sugerencia: correr numeración ${shift} (ej. 40 → ${40 + shift}).`
              : " Sin corrimiento de numeración.",
        }),
      ]),
      analysis.requires_review
        ? el("div", {
            className: "fit-banner",
            text: "Requiere revisión (referencia provisional, desvío extremo o inconsistencia).",
          })
        : null,
      el("label", {}, [el("span", { text: "Perfil a asignar" }), profileSelect]),
      assignButton
    );
    paintSizesSection();
  }

  async function selectProduct(item) {
    state.product = item;
    state.analysis = null;
    state.analysisId = null;
    state.decisionProfile = item.fit_profile_code || "";
    state.thumbUrl = null;
    state.chartName = null;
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

  async function runAnalysis() {
    if (!state.product) return showMessage("Elegí un producto primero.", "error");
    state.sizeLabel = sizeInput.value.trim();
    state.measureText = measureInput.value.trim();
    state.familyCode = family.value;
    const measureCm = parseCm(state.measureText);
    if (!state.sizeLabel) return showMessage("Indicá el talle medido.", "error");
    if (measureCm == null) return showMessage("Indicá la medida en cm.", "error");

    analyzeButton.disabled = true;
    try {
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
      state.decisionProfile = analysis.auto_profile_code || "";
      state.analysisId = null;

      if (persistenceEnabled && allowEdit && analysis.ok) {
        try {
          const profile = state.decisionProfile || analysis.auto_profile_code || "";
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
        } catch (error) {
          console.warn("[fit-guide] no se pudo guardar análisis:", error);
        }
      }

      paintRecommendation();
      showMessage(
        analysis.auto_profile_code
          ? `Calce sugerido: ${profileLabel(analysis.auto_profile_code)}`
          : "No hubo recomendación automática; elegí perfil a mano.",
        analysis.auto_profile_code ? "success" : "error"
      );
    } catch (error) {
      showMessage(fitErrorMessage(error), "error");
    } finally {
      analyzeButton.disabled = false;
    }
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
    try {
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
  });
  sizeInput.addEventListener("input", () => {
    state.sizeLabel = sizeInput.value;
  });
  measureInput.addEventListener("input", () => {
    state.measureText = measureInput.value;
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
      text: "Medí un talle (puede ser solo uno). El sistema sugiere el perfil para toda la curva.",
    }),
    el("div", { className: "fit-grid" }, [
      el("label", {}, [el("span", { text: "Familia" }), family]),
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
    sizesCard
  );

  root.replaceChildren(wrap);
  return { selectProduct };
}
