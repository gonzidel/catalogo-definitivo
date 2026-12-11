// admin/fit-masters-ui.js — Tablas maestras (solo lectura/consulta en Fases 2–3).
import { buildDimensionalMasterTables, ENGINE_ID } from "./fit-analyzer-engine.js?v=m260612";
import { formatCm } from "./size-charts-core.js?v=m260612";

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.appendChild(child);
  return node;
}

function originBadge(origin) {
  return el("span", {
    className: `fit-badge fit-badge-${origin === "medido" ? "measured" : "extra"}`,
    text: origin === "medido" ? "Medido" : "Extrapolado",
  });
}

function statusBadge(status) {
  return el("span", {
    className: `fit-badge fit-badge-${status || "provisional"}`,
    text: status || "provisional",
  });
}

export function mountFitMasters(root, { catalog }) {
  const wrap = el("div", { className: "fit-masters" });
  wrap.appendChild(
    el("p", {
      className: "fit-lead",
      text: "Referencias físicas, largo de pie, métodos, holguras/tolerancias y bandas A–D. El analizador solo usa el set compatible; acá está el detalle completo.",
    })
  );

  // Tablas dimensionales FYL V2.2 (generadas en motor; no son size_charts ML)
  const masters = buildDimensionalMasterTables();
  wrap.appendChild(el("h3", { text: "Tablas dimensionales FYL (pie) · V2.2" }));
  wrap.appendChild(
    el("p", {
      className: "fit-muted",
      text: `${ENGINE_ID}. Longitud de pie por perfil; talles de fábrica se conservan. Independiente de products.size_chart_id (ML). EUR/BRA = orientativo.`,
    })
  );
  const footTable = el("table", { className: "fit-table" }, [
    el("thead", {}, [
      el("tr", {}, ["Talle", "A pie", "B pie", "C pie", "D pie"].map((h) => el("th", { text: h }))),
    ]),
  ]);
  const footBody = el("tbody");
  for (let size = 33; size <= 42; size++) {
    footBody.appendChild(
      el("tr", {}, [
        el("td", { text: String(size) }),
        ...["A", "B", "C", "D"].map((code) =>
          el("td", { text: formatCm(masters.foot_cm[code][size]) })
        ),
      ])
    );
  }
  footTable.appendChild(footBody);
  wrap.appendChild(footTable);
  for (const tab of masters.tables) {
    wrap.appendChild(
      el("div", { className: "fit-card" }, [
        el("div", { className: "fit-card-title" }, [
          el("strong", { text: tab.table_name }),
          el("span", { className: "fit-badge", text: `offset ${tab.dimensional_offset_vs_c}` }),
        ]),
        el("p", {
          className: "fit-muted",
          text: tab.interpretation,
        }),
      ])
    );
  }

  // Familias
  wrap.appendChild(el("h3", { text: "Familias" }));
  const famTable = el("table", { className: "fit-table" }, [
    el("thead", {}, [
      el("tr", {}, ["Código", "Nombre", "Analizador", "Orden"].map((t) => el("th", { text: t }))),
    ]),
  ]);
  const famBody = el("tbody");
  for (const f of catalog.families || []) {
    famBody.appendChild(
      el("tr", {}, [
        el("td", { text: f.code }),
        el("td", { text: f.name }),
        el("td", { text: f.analyzer_enabled ? "Sí" : "No (fuera)" }),
        el("td", { text: String(f.sort_order) }),
      ])
    );
  }
  famTable.appendChild(famBody);
  wrap.appendChild(famTable);

  // Métodos
  wrap.appendChild(el("h3", { text: "Métodos de medición" }));
  for (const m of catalog.methods || []) {
    wrap.appendChild(
      el("div", { className: "fit-card" }, [
        el("div", { className: "fit-card-title" }, [
          el("strong", { text: m.name }),
          statusBadge(m.status),
        ]),
        el("p", { text: m.instructions || "Sin instrucciones." }),
      ])
    );
  }

  // Referencias shoe / foot
  wrap.appendChild(el("h3", { text: "Referencias físicas de calzado (shoe)" }));
  for (const s of (catalog.reference_sets || []).filter((x) => x.kind === "shoe")) {
    wrap.appendChild(renderSet(s, "Largo físico del calzado"));
  }

  wrap.appendChild(el("h3", { text: "Referencias de largo del pie (foot)" }));
  for (const s of (catalog.reference_sets || []).filter((x) => x.kind === "foot")) {
    wrap.appendChild(renderSet(s, "Largo recomendado del pie"));
  }

  // Reglas
  wrap.appendChild(el("h3", { text: "Perfiles, bandas y correcciones sugeridas" }));
  for (const rs of catalog.rule_sets || []) {
    wrap.appendChild(
      el("div", { className: "fit-card" }, [
        el("div", { className: "fit-card-title" }, [
          el("strong", { text: `${rs.name} · v${rs.version}` }),
          statusBadge(rs.status),
        ]),
        el("p", {
          className: "fit-muted",
          text: `Familia: ${rs.family_code || "global"} · tolerancia inconsistencia ${rs.consistency_tol_cm} cm · progresión ${rs.progression_cm} cm`,
        }),
        el("p", { text: rs.notes || "" }),
        (() => {
          const t = el("table", { className: "fit-table" }, [
            el("thead", {}, [
              el("tr", {}, ["Perfil", "Clasificación", "Banda cm", "Shift sugerido"].map((h) => el("th", { text: h }))),
            ]),
          ]);
          const b = el("tbody");
          for (const p of rs.profiles || []) {
            const band = `${p.dev_min_cm ?? "−∞"} … ${p.dev_max_cm ?? "+∞"}`;
            b.appendChild(
              el("tr", {}, [
                el("td", { text: `${p.code} — ${p.label}` }),
                el("td", { text: p.classification }),
                el("td", { text: band }),
                el("td", { text: String(p.suggested_shift) }),
              ])
            );
          }
          t.appendChild(b);
          return t;
        })(),
      ])
    );
  }

  wrap.appendChild(
    el("p", {
      className: "fit-muted",
      text: "Holguras ML (insole_to_foot_cm / foot_size_standard) no se listan aquí: pertenecen al motor de Mercado Libre.",
    })
  );

  root.replaceChildren(wrap);
}

function renderSet(s, kindLabel) {
  return el("div", { className: "fit-card" }, [
    el("div", { className: "fit-card-title" }, [
      el("strong", { text: s.name }),
      statusBadge(s.status),
      el("span", { className: "fit-badge", text: `v${s.version}` }),
    ]),
    el("p", {
      className: "fit-muted",
      text: [
        kindLabel,
        s.family_code,
        s.shoe_type || null,
        s.method_code || null,
      ]
        .filter(Boolean)
        .join(" · "),
    }),
    el("p", { text: s.notes || "" }),
    (() => {
      const t = el("table", { className: "fit-table" }, [
        el("thead", {}, [
          el("tr", {}, ["Talle", "cm", "Origen"].map((h) => el("th", { text: h }))),
        ]),
      ]);
      const b = el("tbody");
      for (const r of s.rows || []) {
        b.appendChild(
          el("tr", {}, [
            el("td", { text: r.size_label }),
            el("td", { text: formatCm(r.measure_cm) }),
            el("td", {}, [originBadge(r.origin)]),
          ])
        );
      }
      t.appendChild(b);
      return t;
    })(),
  ]);
}
