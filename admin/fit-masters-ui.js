// admin/fit-masters-ui.js — Tablas maestras V2.2 (vistas operativas + detalle secundario).
import {
  buildDimensionalMasterTables,
  DEFAULT_PROFILES,
  ENGINE_ID,
  FIT_V2,
  PROFILE_META,
  formatOriginLabel,
} from "./fit-analyzer-engine.js?v=m260612";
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
  const label = formatOriginLabel(origin);
  const kind = String(origin || "").toLowerCase() === "medido" ? "measured" : "extra";
  return el("span", { className: `fit-badge fit-badge-${kind}`, text: label });
}

function statusBadge(status) {
  return el("span", {
    className: `fit-badge fit-badge-${status || "provisional"}`,
    text: status || "provisional",
  });
}

function rangeTable(title, subtitle, getCell) {
  const wrap = el("div", { className: "fit-card" });
  wrap.append(
    el("div", { className: "fit-card-title" }, [el("strong", { text: title })]),
    el("p", { className: "fit-muted", text: subtitle })
  );
  const table = el("table", { className: "fit-table" }, [
    el("thead", {}, [
      el("tr", {}, ["Talle", "A", "B", "C", "D"].map((h) => el("th", { text: h }))),
    ]),
  ]);
  const body = el("tbody");
  for (let size = FIT_V2.size_min; size <= FIT_V2.size_max; size++) {
    body.appendChild(
      el("tr", {}, [
        el("td", { text: String(size) }),
        ...["A", "B", "C", "D"].map((code) => el("td", { text: getCell(size, code) })),
      ])
    );
  }
  table.appendChild(body);
  wrap.appendChild(table);
  return wrap;
}

function formatRangePair(pair) {
  if (!pair || pair[0] == null || pair[1] == null) return "—";
  return `${formatCm(pair[0])}–${formatCm(pair[1])}`;
}

export function mountFitMasters(root, { catalog }) {
  const masters = buildDimensionalMasterTables();
  const wrap = el("div", { className: "fit-masters" });

  wrap.appendChild(
    el("p", {
      className: "fit-lead",
      text: "Tablas dimensionales femeninas FYL V2.2. Tres vistas operativas generadas por el motor. EUR/BRA son orientativos; se conservan talles de fábrica.",
    })
  );

  // Parámetros generales (una sola vez)
  wrap.appendChild(
    el("div", { className: "fit-card" }, [
      el("div", { className: "fit-card-title" }, [
        el("strong", { text: "Parámetros generales" }),
        el("span", { className: "fit-badge", text: ENGINE_ID }),
      ]),
      el("p", {
        className: "fit-muted",
        text: [
          `Pie base: ${formatCm(FIT_V2.base_foot_cm)} cm @ talle ${FIT_V2.base_size}`,
          `paso ${FIT_V2.progression_cm.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")} cm`,
          `holgura cerrado ${formatCm(FIT_V2.allowance_closed_cm)} cm`,
          `abierto ${formatCm(FIT_V2.allowance_open_cm)} cm`,
          "precisión 1 mm",
          "bandas [min, max) vs C",
        ].join(" · "),
      }),
      el(
        "ul",
        { className: "fit-muted" },
        DEFAULT_PROFILES.map((p) =>
          el("li", {
            text: `${p.code} — ${PROFILE_META[p.code].table_name}: desvío ${p.interval_label} cm · offset ${p.suggested_shift}`,
          })
        )
      ),
      el("p", {
        className: "fit-muted",
        text: "Fuera de A–D → REVIEW (sin perfil automático). Independiente de size_charts / foot_size_standard (ML).",
      }),
    ])
  );

  // Tres vistas operativas
  const views = el("div", { className: "fit-master-views" });
  const tabBar = el("div", { className: "fit-tabs" });
  const panels = {
    pie: el("div"),
    cerrado: el("div", { hidden: true }),
    abierto: el("div", { hidden: true }),
  };

  const tabs = [
    { id: "pie", label: "1. Largo del pie A–D" },
    { id: "cerrado", label: "2. Calzado cerrado" },
    { id: "abierto", label: "3. Calzado abierto" },
  ];
  for (const tab of tabs) {
    const btn = el("button", {
      type: "button",
      className: tab.id === "pie" ? "is-active" : "",
      text: tab.label,
    });
    btn.dataset.view = tab.id;
    btn.addEventListener("click", () => {
      for (const t of tabs) {
        tabBar.querySelector(`[data-view="${t.id}"]`)?.classList.toggle("is-active", t.id === tab.id);
        panels[t.id].hidden = t.id !== tab.id;
      }
    });
    tabBar.appendChild(btn);
  }
  views.appendChild(tabBar);

  panels.pie.appendChild(
    rangeTable(
      "Largo del pie (cm)",
      "Referencia dimensional del pie por perfil. No es la medición del producto.",
      (size, code) => formatCm(masters.foot_cm[code][size])
    )
  );
  panels.cerrado.appendChild(
    rangeTable(
      "Base útil — calzado cerrado (rangos A–D)",
      "Longitud interna útil. Rangos discretos 1 mm (inclusivos) generados por el clasificador racional.",
      (size, code) => formatRangePair(masters.classification_ranges_cm.cerrado[size][code])
    )
  );
  panels.cerrado.appendChild(
    rangeTable(
      "Centros esperados — cerrado (pie + 1,0)",
      "Valores calculados (no mediciones físicas registradas).",
      (size, code) => formatCm(masters.useful_center_cm.cerrado[code][size])
    )
  );
  panels.abierto.appendChild(
    rangeTable(
      "Base útil — calzado abierto (rangos A–D)",
      "Superficie útil de apoyo. Rangos discretos 1 mm generados por el mismo motor.",
      (size, code) => formatRangePair(masters.classification_ranges_cm.abierto[size][code])
    )
  );
  panels.abierto.appendChild(
    rangeTable(
      "Centros esperados — abierto (pie + 1,4)",
      "Valores calculados (no mediciones físicas registradas).",
      (size, code) => formatCm(masters.useful_center_cm.abierto[code][size])
    )
  );

  views.append(panels.pie, panels.cerrado, panels.abierto);
  wrap.appendChild(views);

  // Detalle secundario
  const details = el("details", { className: "fit-advanced" }, [
    el("summary", { text: "Detalle técnico, métodos e historial de catálogo" }),
  ]);
  const detailBody = el("div", { className: "fit-advanced-body" });

  detailBody.appendChild(el("h3", { text: "Métodos de medición" }));
  const methodNotes = {
    plantilla_interna:
      "Cerrado: longitud interna útil (talón → punta interior). Abierto: superficie útil de apoyo. Es el método compatible con las referencias V2.2.",
    largo_horma_fisica:
      "Largo exterior del calzado. Método distinto: no se compara automáticamente con las referencias V2.2 de base útil.",
  };
  for (const m of catalog.methods || []) {
    detailBody.appendChild(
      el("div", { className: "fit-card" }, [
        el("div", { className: "fit-card-title" }, [
          el("strong", { text: m.name }),
          statusBadge(m.status),
        ]),
        el("p", { text: methodNotes[m.code] || m.instructions || "Sin instrucciones." }),
        m.instructions && methodNotes[m.code]
          ? el("p", { className: "fit-muted", text: m.instructions })
          : null,
      ].filter(Boolean))
    );
  }
  detailBody.appendChild(
    el("p", {
      className: "fit-muted",
      text: "Largo del pie: referencia dimensional del estándar FYL, no una medición del producto a clasificar.",
    })
  );

  detailBody.appendChild(el("h3", { text: "Familias" }));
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
  detailBody.appendChild(famTable);

  detailBody.appendChild(el("h3", { text: "Referencias del catálogo (semilla / RPC)" }));
  for (const s of catalog.reference_sets || []) {
    detailBody.appendChild(renderSet(s));
  }

  detailBody.appendChild(el("h3", { text: "Bandas continuas A–D (desde motor)" }));
  const bandTable = el("table", { className: "fit-table" }, [
    el("thead", {}, [
      el("tr", {}, ["Perfil", "Intervalo cm vs C", "Offset", "Nombre"].map((h) => el("th", { text: h }))),
    ]),
  ]);
  const bandBody = el("tbody");
  for (const p of DEFAULT_PROFILES) {
    bandBody.appendChild(
      el("tr", {}, [
        el("td", { text: p.code }),
        el("td", { text: p.interval_label }),
        el("td", { text: String(p.suggested_shift) }),
        el("td", { text: p.table_name || p.label }),
      ])
    );
  }
  bandTable.appendChild(bandBody);
  detailBody.appendChild(bandTable);

  detailBody.appendChild(
    el("p", {
      className: "fit-muted",
      text: "Holguras ML (insole_to_foot_cm / foot_size_standard) no se listan aquí: pertenecen al motor de Mercado Libre.",
    })
  );

  details.appendChild(detailBody);
  wrap.appendChild(details);
  root.replaceChildren(wrap);
}

function renderSet(s) {
  const kindLabel =
    s.kind === "foot"
      ? "Referencia de largo de pie (no es medición del producto)"
      : s.shoe_type === "abierto"
        ? "Base útil abierta (superficie de apoyo)"
        : s.shoe_type === "cerrado"
          ? "Base útil cerrada (longitud interna)"
          : "Referencia de calzado";
  return el("div", { className: "fit-card" }, [
    el("div", { className: "fit-card-title" }, [
      el("strong", { text: s.name }),
      statusBadge(s.status),
      el("span", { className: "fit-badge", text: `v${s.version}` }),
    ]),
    el("p", {
      className: "fit-muted",
      text: [kindLabel, s.family_code, s.shoe_type || null, s.method_code || null].filter(Boolean).join(" · "),
    }),
    el("p", { text: s.notes || "" }),
    (() => {
      const t = el("table", { className: "fit-table" }, [
        el("thead", {}, [el("tr", {}, ["Talle", "cm", "Origen"].map((h) => el("th", { text: h })))]),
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
