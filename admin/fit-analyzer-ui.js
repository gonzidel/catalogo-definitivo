// admin/fit-analyzer-ui.js — Pantalla única del analizador de calce.
import { analyzeFit, PROFILE_META } from "./fit-analyzer-engine.js?v=m260607";
import { buildEngineCatalog, fitErrorMessage, saveSizeAnalysis } from "./fit-module-api.js?v=m260607";
import { mountFitAssignPanel } from "./fit-assign-ui.js?v=m260607";
import { can } from "./auth-state.js?v=m260607";
import { formatCm, parseCm } from "./size-charts-core.js?v=m260607";

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "html") node.innerHTML = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.appendChild(child);
  return node;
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
  if (code.startsWith("inconsistencia_medidas:")) return `Mediciones inconsistentes (dispersión ${code.split(":")[1]} cm). Revisá.`;
  if (code.startsWith("desvio_extremo")) {
    return `Desvío negativo extremo (≤ −1,75 cm): requiere revisión adicional. ${code}`;
  }
  return code;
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
  const canSave = allowEdit && persistenceEnabled;

  const state = {
    familyCode: "femenino",
    shoeType: "cerrado",
    baseType: "individual",
    methodCode: "plantilla_interna",
    manufacturer: "",
    supplier: "",
    rows: [{ size_label: "37", measure_text: "24,0" }],
    lastResult: null,
    decisionProfile: "",
    decisionNotes: "",
    decisionMode: "accept", // accept | manual
    savedAnalysisId: null,
  };

  const families = (catalog.families || []).filter((f) => f.analyzer_enabled);
  const methods = catalog.methods || [];

  const form = el("div", { className: "fit-analyzer" });
  const resultBox = el("div", { className: "fit-result", id: "fit-result" });
  const assignBox = el("div", { className: "fit-assign-host" });
  const rowsBox = el("div", { className: "fit-rows" });

  function currentMethod() {
    return methods.find((m) => m.code === state.methodCode) || methods[0];
  }

  function renderRows() {
    rowsBox.replaceChildren();
    state.rows.forEach((row, idx) => {
      const line = el("div", { className: "fit-row" }, [
        el("label", {}, [
          el("span", { text: "Talle original" }),
          el("input", {
            type: "text",
            value: row.size_label,
            placeholder: "37 o 37/38",
            onInput: (e) => {
              state.rows[idx].size_label = e.target.value;
              recompute();
            },
          }),
        ]),
        el("label", {}, [
          el("span", { text: "Medida (cm)" }),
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
      ]);
      rowsBox.appendChild(line);
    });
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
    const { out, errors } = collectMeasurements();
    if (errors.length) {
      state.lastResult = null;
      state.savedAnalysisId = null;
      resultBox.replaceChildren(el("div", { className: "fit-warn", text: errors[0] }));
      assignBox.replaceChildren();
      return;
    }
    if (!out.length) {
      state.lastResult = null;
      state.savedAnalysisId = null;
      resultBox.replaceChildren(
        el("p", { className: "fit-muted", text: "Ingresá talle y medida para ver la recomendación." })
      );
      assignBox.replaceChildren();
      return;
    }
    const engineCatalog = buildEngineCatalog(catalog, {
      familyCode: state.familyCode,
      shoeType: state.shoeType,
      methodCode: state.methodCode,
    });
    const result = analyzeFit(
      {
        familyCode: state.familyCode,
        shoeType: state.shoeType,
        baseType: state.baseType,
        methodCode: state.methodCode,
        measurements: out,
      },
      engineCatalog
    );
    state.lastResult = result;
    state.savedAnalysisId = null;
    if (result.auto_profile_code && state.decisionMode === "accept") {
      state.decisionProfile = result.auto_profile_code;
    } else if (!result.auto_profile_code) {
      // Bases compartidas / sin refs: forzar clasificación manual sin arrastrar perfil previo
      state.decisionMode = "manual";
      state.decisionProfile = "";
    }
    paintResult(result);
  }

  function paintResult(result) {
    resultBox.replaceChildren();
    if (!result.ok) {
      resultBox.appendChild(el("div", { className: "fit-warn", text: result.error || "No se pudo analizar." }));
      return;
    }

    const headline = result.auto_profile_code
      ? `Perfil sugerido: ${result.auto_profile_code} — ${result.auto_profile_label}`
      : state.baseType === "compartida"
        ? "Base compartida: sin recomendación automática"
        : "Sin recomendación automática";

    resultBox.append(
      el("div", { className: "fit-headline", text: headline }),
      el("div", {
        className: "fit-meta",
        text: [
          result.aggregate_dev_cm != null ? `Desvío agregado: ${formatCm(result.aggregate_dev_cm)} cm` : null,
          result.auto_suggested_shift != null
            ? `Corrección sugerida: ${result.auto_suggested_shift} talle(s) (no se aplica sola)`
            : null,
          `Referencias: ${result.reference_status}`,
          result.requires_review ? "Revisión requerida" : null,
        ]
          .filter(Boolean)
          .join(" · "),
      })
    );

    const table = el("table", { className: "fit-table" }, [
      el("thead", {}, [
        el("tr", {}, ["Talle", "Medida", "Ref.", "Δ cm", "Origen", "Estado"].map((t) => el("th", { text: t }))),
      ]),
    ]);
    const body = el("tbody");
    for (const row of result.rows) {
      body.appendChild(
        el("tr", {}, [
          el("td", { text: row.size_label + (row.is_double ? " (doble)" : "") }),
          el("td", { text: formatCm(row.measure_cm) }),
          el("td", { text: row.ref_cm != null ? formatCm(row.ref_cm) : "—" }),
          el("td", { text: row.dev_cm != null ? formatCm(row.dev_cm) : "—" }),
          el("td", { text: row.ref_origin || "—" }),
          el("td", { text: row.row_status }),
        ])
      );
    }
    table.appendChild(body);
    resultBox.appendChild(table);

    if (result.warnings?.length) {
      resultBox.appendChild(
        el(
          "ul",
          { className: "fit-warnings" },
          result.warnings.map((w) => el("li", { text: warnLabel(w) }))
        )
      );
    }

    if (result.numbering_preview?.length) {
      resultBox.appendChild(
        el("div", { className: "fit-preview" }, [
          el("strong", { text: "Vista previa de equivalencias (solo sugerencia): " }),
          el("span", {
            text: result.numbering_preview
              .map((p) => (p.suggested ? `${p.original} → ${p.suggested}` : `${p.original} (revisar)`))
              .join(" · "),
          }),
        ])
      );
    }

    const decision = el("div", { className: "fit-decision" }, [
      el("h3", { text: "Confirmación" }),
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
          el("span", { text: "Clasificar manualmente" }),
        ]),
      ]),
    ]);

    if (state.decisionMode === "manual" || !result.auto_profile_code) {
      const select = el("select", {
        onChange: (e) => {
          state.decisionProfile = e.target.value;
        },
      });
      select.appendChild(el("option", { value: "", text: "Elegí perfil A–D" }));
      for (const code of ["A", "B", "C", "D"]) {
        select.appendChild(
          el("option", {
            value: code,
            text: `${code} — ${PROFILE_META[code].label} (shift ${PROFILE_META[code].suggested_shift})`,
            selected: state.decisionProfile === code,
          })
        );
      }
      decision.appendChild(el("label", {}, [el("span", { text: "Perfil final" }), select]));
    } else {
      decision.appendChild(
        el("p", {
          className: "fit-muted",
          text: `Se guardará como ${result.auto_profile_code} (${PROFILE_META[result.auto_profile_code].label}).`,
        })
      );
    }

    if (!persistenceEnabled) {
      decision.appendChild(
        el("div", {
          className: "fit-banner",
          text: "Guardado deshabilitado: Supabase no tiene el módulo 421 disponible. Podés calcular con referencias compatibles, pero no se persiste nada en el navegador.",
        })
      );
    }

    decision.append(
      el("label", {}, [
        el("span", { text: "Motivo / notas" }),
        el("textarea", {
          rows: 2,
          value: state.decisionNotes,
          placeholder: "Opcional: por qué confirmás o modificás",
          onInput: (e) => {
            state.decisionNotes = e.target.value;
          },
        }),
      ]),
      el("button", {
        type: "button",
        className: "btn-primary",
        text: !persistenceEnabled
          ? "Guardar (requiere Supabase 421)"
          : allowEdit
            ? "Guardar análisis"
            : "Sin permiso para guardar",
        disabled: !canSave,
        onClick: () => persist(result),
      })
    );
    resultBox.appendChild(decision);
    if (result.ok) {
      mountFitAssignPanel(assignBox, {
        showMessage,
        allowEdit,
        analysisId: state.savedAnalysisId,
        initialProfile:
          state.decisionProfile || result.auto_profile_code || "",
        familyCode: state.familyCode,
        suggestedShift:
          PROFILE_META[state.decisionProfile || result.auto_profile_code]?.suggested_shift ??
          result.auto_suggested_shift,
        referenceStatus: result.reference_status,
        baseType: state.baseType,
      });
    }
  }

  async function persist(result) {
    if (!persistenceEnabled) {
      showMessage("No se puede guardar: falta el módulo 421 en Supabase. Solo cálculo local.", "error");
      return;
    }
    const { out, errors } = collectMeasurements();
    if (errors.length || !out.length) {
      showMessage(errors[0] || "Nada para guardar", "error");
      return;
    }
    const profile =
      state.decisionMode === "accept" && result.auto_profile_code
        ? result.auto_profile_code
        : state.decisionProfile;
    if (!profile) {
      showMessage("Elegí un perfil final (A–D) antes de guardar.", "error");
      return;
    }
    const shift = PROFILE_META[profile]?.suggested_shift ?? null;
    const payload = {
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
      decision_shift: shift,
      decision_source:
        state.decisionMode === "accept" && profile === result.auto_profile_code ? "accepted_auto" : "manual",
      decision_notes: state.decisionNotes || null,
    };
    try {
      const saved = await saveSizeAnalysis(payload);
      state.savedAnalysisId = saved.id;
      showMessage(`Análisis guardado en Supabase (${String(saved.id).slice(0, 8)}…).`);
      openFitAssignForAnalysis(assignBox, { ...payload, id: saved.id }, { showMessage, allowEdit });
    } catch (error) {
      showMessage(fitErrorMessage(error), "error");
    }
  }

  // Controles principales
  const familySelect = el("select", {
    onChange: (e) => {
      state.familyCode = e.target.value;
      recompute();
    },
  });
  for (const f of families) {
    familySelect.appendChild(
      el("option", { value: f.code, text: f.name, selected: f.code === state.familyCode })
    );
  }

  const methodSelect = el("select", {
    onChange: (e) => {
      state.methodCode = e.target.value;
      paintInstructions();
      recompute();
    },
  });
  for (const m of methods) {
    methodSelect.appendChild(
      el("option", { value: m.code, text: `${m.name} (${m.status})`, selected: m.code === state.methodCode })
    );
  }

  const instructions = el("p", { className: "fit-instructions" });
  function paintInstructions() {
    const m = currentMethod();
    instructions.textContent = m?.instructions || "Elegí un método de medición.";
  }

  const advanced = el("details", { className: "fit-advanced" }, [
    el("summary", { text: "Opciones avanzadas" }),
    el("div", { className: "fit-advanced-body" }, [
      el("label", {}, [el("span", { text: "Método de medición" }), methodSelect]),
      el("label", {}, [
        el("span", { text: "Fabricante / proveedor" }),
        el("input", {
          type: "text",
          placeholder: "Opcional",
          onInput: (e) => {
            state.manufacturer = e.target.value;
          },
        }),
      ]),
      el("label", {}, [
        el("span", { text: "Proveedor (nota)" }),
        el("input", {
          type: "text",
          placeholder: "Opcional",
          onInput: (e) => {
            state.supplier = e.target.value;
          },
        }),
      ]),
      el("p", {
        className: "fit-muted",
        text: "Tolerancias y bandas A–D se administran en Tablas maestras (versionadas). No se editan acá.",
      }),
    ]),
  ]);

  form.append(
    el("p", {
      className: "fit-lead",
      text: "Prioridad: mediciones → resultado → perfil → equivalencias → guardar. Referencias y bandas completas están en Tablas maestras.",
    }),
    el("div", { className: "fit-grid" }, [
      el("label", {}, [el("span", { text: "Familia" }), familySelect]),
      el("label", {}, [
        el("span", { text: "Abierto / cerrado" }),
        el("select", {
          onChange: (e) => {
            state.shoeType = e.target.value;
            recompute();
          },
        }, [
          el("option", { value: "cerrado", text: "Cerrado", selected: true }),
          el("option", { value: "abierto", text: "Abierto" }),
        ]),
      ]),
      el("label", {}, [
        el("span", { text: "Base" }),
        el("select", {
          onChange: (e) => {
            state.baseType = e.target.value;
            recompute();
          },
        }, [
          el("option", { value: "individual", text: "Individual", selected: true }),
          el("option", { value: "compartida", text: "Compartida" }),
        ]),
      ]),
    ]),
    el("div", { className: "fit-rows-head" }, [
      el("h3", { text: "1. Mediciones" }),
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
    el("h3", { className: "fit-result-title", text: "2. Resultado y decisión" }),
    resultBox,
    el("h3", { className: "fit-result-title", text: "3. Asignación a productos" }),
    assignBox,
    advanced
  );

  // Instrucciones breves dentro de avanzadas (no ocupan la pantalla principal)
  advanced.querySelector(".fit-advanced-body")?.prepend(instructions);

  if (!persistenceEnabled) {
    form.prepend(
      el("div", {
        className: "fit-banner",
        text: "Cálculo local activo (referencias semilla). Guardado e historial requieren migración 421 en Supabase — no se usa localStorage.",
      })
    );
  }

  root.replaceChildren(form);
  paintInstructions();
  renderRows();
  recompute();

  return {
    openAssignForAnalysis: (analysis) =>
      openFitAssignForAnalysis(assignBox, analysis, { showMessage, allowEdit }),
  };
}
