// admin/fit-history-ui.js — Historial de análisis con acceso a asignación de productos.
import { fitErrorMessage, getSizeAnalysis, listSizeAnalyses } from "./fit-module-api.js?v=m260607";
import { formatCm } from "./size-charts-core.js?v=m260607";

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.appendChild(child);
  return node;
}

function fmtDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-AR");
  } catch {
    return String(iso);
  }
}

export async function mountFitHistory(root, { showMessage, onAssign } = {}) {
  root.replaceChildren(el("div", { className: "loading", text: "Cargando historial…" }));
  try {
    const { rows, source } = await listSizeAnalyses(80);
    const wrap = el("div", { className: "fit-history" });
    wrap.appendChild(
      el("p", {
        className: "fit-lead",
        text: "Análisis guardados para calibrar el sistema y reutilizar el perfil en productos.",
      })
    );
    if (source === "unavailable") {
      wrap.appendChild(
        el("div", {
          className: "fit-banner",
          text: "Historial no disponible: Supabase sin módulo 421 / RPC. No hay copia en localStorage.",
        })
      );
      wrap.appendChild(el("div", { className: "empty-state", text: "Sin fuente de verdad para listar análisis." }));
      root.replaceChildren(wrap);
      return;
    }
    if (!rows.length) {
      wrap.appendChild(el("div", { className: "empty-state", text: "Todavía no hay análisis guardados." }));
      root.replaceChildren(wrap);
      return;
    }

    const detail = el("div", { className: "fit-history-detail" });
    const list = el("div", { className: "fit-history-list" });
    for (const row of rows) {
      const btn = el("button", {
        type: "button",
        className: "fit-history-item",
        onClick: async () => {
          detail.replaceChildren(el("div", { className: "loading", text: "Cargando…" }));
          try {
            const full = await getSizeAnalysis(row.id);
            paintDetail(detail, full, onAssign);
          } catch (error) {
            detail.replaceChildren(el("div", { className: "message error", text: fitErrorMessage(error) }));
          }
        },
      });
      btn.append(
        el("strong", {
          text: `${row.family_code || "—"} · ${row.auto_profile_code || row.decision_profile_code || "sin perfil"}`,
        }),
        el("span", {
          text: `${fmtDate(row.created_at)} · ${row.base_type || "—"} · ${row.shoe_type || "—"} · ${
            row.measurements_count ?? (row.measurements || []).length
          } med.`,
        })
      );
      list.appendChild(btn);
    }
    wrap.append(list, detail);
    root.replaceChildren(wrap);
  } catch (error) {
    root.replaceChildren(el("div", { className: "message error", text: fitErrorMessage(error) }));
    showMessage(fitErrorMessage(error), "error");
  }
}

function paintDetail(root, full, onAssign) {
  const meas = full.measurements || full.auto_result?.rows || [];
  root.replaceChildren(
    el("div", { className: "fit-card" }, [
      el("h3", { text: "Detalle del análisis" }),
      el("p", {
        text: [
          `Familia: ${full.family_code}`,
          `Tipo: ${full.shoe_type}`,
          `Base: ${full.base_type}`,
          `Método: ${full.method_code}`,
          full.manufacturer ? `Fabricante: ${full.manufacturer}` : null,
          full.supplier ? `Proveedor: ${full.supplier}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      }),
      el("p", {
        text: `Auto: ${full.auto_profile_code || "—"} (shift ${full.auto_suggested_shift ?? "—"}) · Final: ${
          full.decision_profile_code || "—"
        } (${full.decision_source})`,
      }),
      el("p", {
        className: "fit-muted",
        text: `Refs ${full.reference_status} · rule ${full.rule_set_id || "—"} · shoeRef ${
          full.shoe_reference_set_id || "—"
        } · ${fmtDate(full.created_at)}`,
      }),
      full.decision_notes ? el("p", { text: `Notas: ${full.decision_notes}` }) : null,
      el("button", {
        type: "button",
        className: "btn-primary",
        text: "Asignar a productos",
        onClick: () => {
          if (typeof onAssign === "function") {
            onAssign(full);
            return;
          }
          root.dispatchEvent(
            new CustomEvent("fit:open-assign", {
              bubbles: true,
              detail: { analysis: full },
            })
          );
        },
      }),
      (() => {
        const t = el("table", { className: "fit-table" }, [
          el("thead", {}, [
            el("tr", {}, ["Talle", "Medida", "Ref", "Δ", "Estado"].map((h) => el("th", { text: h }))),
          ]),
        ]);
        const b = el("tbody");
        for (const m of meas) {
          b.appendChild(
            el("tr", {}, [
              el("td", { text: m.size_label }),
              el("td", { text: formatCm(m.measure_cm) }),
              el("td", { text: m.ref_cm != null ? formatCm(m.ref_cm) : "—" }),
              el("td", { text: m.dev_cm != null ? formatCm(m.dev_cm) : "—" }),
              el("td", { text: m.row_status || "—" }),
            ])
          );
        }
        t.appendChild(b);
        return t;
      })(),
    ])
  );
}
