// admin/size-charts-app.js — Carcasa del módulo Talles y calces.
import { requireAuth } from "./admin-auth.js?v=m260607";
import { preloadAuthState, can } from "./auth-state.js?v=m260607";
import { loadFitCatalog } from "./fit-module-api.js?v=m260607";
import { mountFitGuidePanel } from "./fit-guide-ui.js?v=m260607";
import { mountFitAnalyzer } from "./fit-analyzer-ui.js?v=m260607";
import { mountFitMasters } from "./fit-masters-ui.js?v=m260607";
import { mountFitHistory } from "./fit-history-ui.js?v=m260607";
import { mountFitAssignPanel } from "./fit-assign-ui.js?v=m260607";
import { mountFitBulkPanel } from "./fit-bulk-ui.js?v=m260607";
import { initMlChartsPanel } from "./size-charts.js?v=m260607";

const tabs = Array.from(document.querySelectorAll("[data-fit-tab]"));
const panels = {
  guide: document.getElementById("panel-guide"),
  analyzer: document.getElementById("panel-analyzer"),
  masters: document.getElementById("panel-masters"),
  history: document.getElementById("panel-history"),
  assign: document.getElementById("panel-assign"),
  bulk: document.getElementById("panel-bulk"),
  ml: document.getElementById("panel-ml"),
};

let catalog = null;
const mounted = {
  guide: false,
  analyzer: false,
  masters: false,
  history: false,
  assign: false,
  bulk: false,
  ml: false,
};

function showMessage(text, type = "success") {
  const box = document.getElementById("message-container");
  if (!box) return;
  const messageEl = document.createElement("div");
  messageEl.className = `message ${type}`;
  messageEl.textContent = text;
  box.replaceChildren(messageEl);
  setTimeout(() => messageEl.remove(), 7000);
}

function activateTab(name) {
  for (const tab of tabs) {
    const on = tab.dataset.fitTab === name;
    tab.setAttribute("aria-selected", String(on));
    tab.classList.toggle("is-active", on);
  }
  for (const [key, panel] of Object.entries(panels)) {
    if (!panel) continue;
    panel.hidden = key !== name;
  }
  const hash = `#${name}`;
  if (location.hash !== hash) history.replaceState(null, "", hash);
}

function openAssignment(analysis = null) {
  activateTab("assign");
  mountFitAssignPanel(panels.assign, {
    showMessage,
    allowEdit: can("products", "edit"),
    analysisId: analysis?.id || analysis?.analysis_id || null,
    initialProfile: analysis?.decision_profile_code || analysis?.auto_profile_code || "",
    familyCode: analysis?.family_code || "",
    suggestedShift: analysis?.decision_shift ?? analysis?.auto_suggested_shift ?? null,
    referenceStatus: analysis?.reference_status || "provisional",
    baseType: analysis?.base_type || "individual",
  });
  mounted.assign = true;
}

async function ensureTab(name) {
  if (!can("products", "view")) return;
  const historyWasMounted = mounted.history;
  if (name === "guide" && !mounted.guide && panels.guide) {
    mountFitGuidePanel(panels.guide, { catalog, showMessage });
    mounted.guide = true;
  }
  if (name === "analyzer" && !mounted.analyzer) {
    mountFitAnalyzer(panels.analyzer, { catalog, showMessage });
    mounted.analyzer = true;
  }
  if (name === "masters" && !mounted.masters) {
    mountFitMasters(panels.masters, { catalog });
    mounted.masters = true;
  }
  if (name === "history" && !mounted.history) {
    await mountFitHistory(panels.history, { showMessage, onAssign: openAssignment });
    mounted.history = true;
  }
  if (name === "assign" && !mounted.assign) {
    openAssignment();
  }
  if (name === "bulk" && !mounted.bulk) {
    await mountFitBulkPanel(panels.bulk, {
      showMessage,
      allowEdit: can("products", "edit"),
    });
    mounted.bulk = true;
  }
  if (name === "ml" && !mounted.ml) {
    await initMlChartsPanel(panels.ml, { showMessage });
    mounted.ml = true;
  }
  // Historial: refrescar al volver a entrar
  if (name === "history" && historyWasMounted) {
    await mountFitHistory(panels.history, { showMessage, onAssign: openAssignment });
  }
}

async function init() {
  const user = await requireAuth();
  if (!user) return;
  await preloadAuthState();

  if (!can("products", "view")) {
    document.getElementById("fit-tab-panels")?.replaceChildren(
      Object.assign(document.createElement("div"), {
        className: "message error",
        textContent: "No tenés permiso para ver el módulo de talles (Productos).",
      })
    );
    return;
  }

  catalog = await loadFitCatalog();
  const sourceEl = document.getElementById("fit-catalog-source");
  if (sourceEl) {
    sourceEl.textContent =
      catalog.source === "rpc"
        ? "Catálogo desde Supabase (421)."
        : "Catálogo local de semilla (421 no aplicada en este entorno).";
  }

  for (const tab of tabs) {
    tab.addEventListener("click", async () => {
      const name = tab.dataset.fitTab;
      activateTab(name);
      await ensureTab(name);
    });
  }

  const initial = (location.hash || "#guide").replace("#", "");
  const start = panels[initial] ? initial : "guide";
  activateTab(start);
  await ensureTab(start);
}

init().catch((error) => {
  console.error("[size-charts-app] init failed:", error);
  showMessage(error?.message || "No se pudo iniciar el módulo de talles.", "error");
});
