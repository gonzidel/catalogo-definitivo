// admin/product-size-chart.js — Selector de tabla ML en el formulario de producto.
// Solo lista y asigna size_chart_id. Alta/edición/duplicado viven en size-charts.html.
// Regla clave: size_chart_id entra al payload solo si el selector cargó bien;
// si la carga falla no se envía y la asignación existente no se toca.
import { listSizeCharts } from "./size-charts-shared.js?v=m260607";
import {
  MEASURE_TYPES,
  chartStatus,
  isAssignable,
  sizeChartErrorMessage,
} from "./size-charts-core.js?v=m260607";

/** Mensaje para errores al guardar el producto (el trigger de la 378 rechaza tablas no asignables). */
export function productSaveErrorMessage(error) {
  const message = String(error?.message ?? "");
  return /SIZE_CHART_/.test(message) ? `Tabla de talles: ${sizeChartErrorMessage(error)}` : message;
}

/**
 * @param {{ getCategory: () => string, canEdit: () => boolean }} deps
 */
export function createProductSizeChartControl({ getCategory, canEdit }) {
  const field = document.getElementById("size-chart-field");
  const select = document.getElementById("size-chart");
  const hint = document.getElementById("size-chart-hint");
  const retryBtn = document.getElementById("size-chart-retry-btn");

  const state = {
    loaded: false,
    loadError: null,
    charts: [],
    originalId: null,
    selectedId: null,
    notice: "",
  };

  const findChart = (id) => state.charts.find((chart) => chart.id === id) || null;

  function chartOptionLabel(chart) {
    const status = chartStatus(chart);
    if (status === "complete") return chart.name;
    return `${chart.name} (${status === "archived" ? "archivada" : "incompleta"})`;
  }

  function renderOptions() {
    if (!select) return;
    select.replaceChildren();
    if (!state.loaded) {
      select.appendChild(new Option(state.loadError ? "No disponible" : "Cargando…", ""));
      select.disabled = true;
      return;
    }
    select.appendChild(new Option("Sin tabla", ""));
    for (const chart of state.charts) {
      const status = chartStatus(chart);
      if (status === "archived" && chart.id !== state.selectedId) continue;
      const option = new Option(chartOptionLabel(chart), chart.id);
      option.disabled = !isAssignable(chart);
      select.appendChild(option);
    }
    if (state.selectedId && !findChart(state.selectedId)) {
      const option = new Option("(tabla no encontrada)", state.selectedId);
      option.disabled = true;
      select.appendChild(option);
    }
    select.disabled = !canEdit();
    select.value = state.selectedId || "";
  }

  function renderHint() {
    if (!hint) return;
    if (!state.loaded) {
      hint.textContent = state.loadError
        ? `No se pudo cargar: ${state.loadError} La tabla asignada no se modificará.`
        : "";
      return;
    }
    const chart = findChart(state.selectedId);
    const parts = [];
    const active = state.charts.filter((c) => chartStatus(c) !== "archived");
    const complete = active.filter((c) => chartStatus(c) === "complete");
    const drafts = active.filter((c) => chartStatus(c) === "draft");
    if (chart) {
      parts.push(`${MEASURE_TYPES[chart.measure_type] || chart.measure_type} · ${chart.rows_count} talles.`);
      if (chartStatus(chart) === "archived") {
        parts.push("Archivada: el producto la conserva, pero no se puede volver a elegir.");
      } else if (chartStatus(chart) === "draft") {
        parts.push("Incompleta: completá las medidas en Talles y calces → Tablas ML antes de asignarla.");
      }
    } else if (!state.selectedId) {
      if (active.length === 0) {
        parts.push(
          "Todavía no hay tablas. Creá y completá una en Talles y calces → Tablas ML; después volvé a elegirla acá."
        );
      } else if (complete.length === 0 && drafts.length > 0) {
        parts.push(
          `Hay ${drafts.length} tabla(s) en borrador. Completalas en el módulo Talles y calces; las incompletas aparecen deshabilitadas.`
        );
      } else {
        parts.push("Solo asignación a este producto. Alta y edición: Talles y calces → Tablas ML.");
      }
    }
    if (state.notice) parts.push(state.notice);
    hint.textContent = parts.join(" ");
  }

  function renderButtons() {
    if (retryBtn) retryBtn.style.display = state.loadError ? "" : "none";
  }

  function refreshVisibility() {
    if (!field) return;
    const visible = getCategory() === "Calzado" || !!state.originalId || !!state.selectedId;
    field.style.display = visible ? "" : "none";
  }

  function render() {
    renderOptions();
    renderHint();
    renderButtons();
    refreshVisibility();
  }

  async function load() {
    state.loadError = null;
    state.loaded = false;
    render();
    try {
      state.charts = await listSizeCharts();
      state.loaded = true;
    } catch (error) {
      console.warn("[size-charts] no se pudo cargar el selector:", error);
      state.charts = [];
      state.loadError = sizeChartErrorMessage(error);
    }
    render();
  }

  select?.addEventListener("change", () => {
    state.selectedId = select.value || null;
    state.notice = "";
    renderHint();
    renderButtons();
  });
  select?.form?.addEventListener("reset", () => {
    setTimeout(() => {
      state.originalId = null;
      state.selectedId = null;
      state.notice = "";
      render();
    });
  });
  retryBtn?.addEventListener("click", load);

  return {
    init: load,
    refreshVisibility,
    /** Vuelve a pintar habilitando o apagando según el permiso actual. */
    refreshEditable: () => render(),

    /** Producto cargado desde la base. */
    setProduct(sizeChartId) {
      state.originalId = sizeChartId || null;
      state.selectedId = state.originalId;
      state.notice = "";
      render();
    },

    resetForNew() {
      state.originalId = null;
      state.selectedId = null;
      state.notice = "";
      render();
    },

    /** Clonar: conserva la tabla solo si sigue activa y completa. Devuelve un aviso o "". */
    prepareClone() {
      state.originalId = null;
      let warning = "";
      if (state.selectedId) {
        if (!state.loaded) {
          warning = "No se pudieron cargar las tablas de talles: el clon queda sin tabla.";
        } else {
          const chart = findChart(state.selectedId);
          if (!chart || !isAssignable(chart)) {
            const reason = !chart ? "no disponible" : chartStatus(chart) === "archived" ? "archivada" : "incompleta";
            warning = `El clon queda sin tabla de talles porque la original está ${reason}.`;
            state.selectedId = null;
          }
        }
      }
      state.notice = warning;
      render();
      return warning;
    },

    /** Copia la tabla de talles de otro producto (solo si sigue activa y completa). Devuelve un aviso o "". */
    copyFrom(sizeChartId) {
      if (!sizeChartId) return "El producto origen no tiene tabla de talles.";
      if (!state.loaded) return "No se pudieron cargar las tablas de talles.";
      const chart = findChart(sizeChartId);
      if (!chart || !isAssignable(chart)) return "La tabla de talles del producto origen está archivada o incompleta: no se copió.";
      state.selectedId = sizeChartId;
      state.notice = "";
      render();
      return "";
    },

    /** Campos a sumar al insert/update de products. */
    payloadField() {
      if (!state.loaded || !select) return {};
      return { size_chart_id: select.value || null };
    },
  };
}
