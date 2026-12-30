// admin/qz-printing.js
// Módulo compartido: única fuente de carga y conexión al agente de impresión.
// Usa GZ (agente local propio, admin/gz-shim.js + gz-agent/):
// sin certificados ni popups de "confiar en este sitio". Todas las páginas
// que importan este módulo cargan admin/gz-shim.js antes, así que `qz` acá
// abajo siempre termina siendo el shim de GZ.

const QZ_TRAY_SCRIPT_SRC = "./gz-shim.js";

let qzLibraryReadyPromise = null;
let qzConnectChain = Promise.resolve();
/** Contador temporal para validación operativa (doble connect / cola). */
let qzConnectRunnerInvocations = 0;

/** Observabilidad runtime: envuelve la API de impresión para dejar traza. No altera la conexión. */
let qzRuntimeTraceInstalled = false;

function qzTraceSnapshot() {
  return {
    timestamp: new Date().toISOString(),
    websocketActive:
      typeof qz !== "undefined" && qz && qz.websocket && qz.websocket.isActive() === true,
  };
}

function qzTraceLine(action, extra) {
  const row = Object.assign({ action }, qzTraceSnapshot(), extra || {});
  console.log("[QZ TRACE]", row);
}

function tracePromise(action, p) {
  return Promise.resolve(p).then(
    (v) => {
      qzTraceLine(action, { promise: "resolved" });
      return v;
    },
    (e) => {
      qzTraceLine(action, {
        promise: "rejected",
        errorMessage: e && e.message ? e.message : String(e),
      });
      throw e;
    }
  );
}

/**
 * Instala una sola vez la traza de los métodos qz.* listados.
 * Debe ejecutarse cuando `qz` ya está definido.
 */
function installQzRuntimeTrace() {
  if (qzRuntimeTraceInstalled) return;
  if (typeof qz === "undefined" || !qz) return;
  qzRuntimeTraceInstalled = true;

  try {
    if (
      qz.websocket &&
      typeof qz.websocket.connect === "function" &&
      !qz.websocket.__qzTraceWrappedConnect
    ) {
      const orig = qz.websocket.connect.bind(qz.websocket);
      qz.websocket.__qzTraceWrappedConnect = true;
      qz.websocket.connect = function () {
        qzTraceLine("api_websocket_connect");
        return tracePromise("api_websocket_connect", orig.apply(qz.websocket, arguments));
      };
    }
  } catch (e) {
    qzTraceLine("wrap_websocket_connect_skip", { message: e.message });
  }

  try {
    if (qz.printers && typeof qz.printers.find === "function" && !qz.printers.__qzTraceWrappedFind) {
      const orig = qz.printers.find.bind(qz.printers);
      qz.printers.__qzTraceWrappedFind = true;
      qz.printers.find = function () {
        qzTraceLine("api_printers_find", { args: Array.prototype.slice.call(arguments) });
        return tracePromise("api_printers_find", orig.apply(qz.printers, arguments));
      };
    }
  } catch (e) {
    qzTraceLine("wrap_printers_find_skip", { message: e.message });
  }

  try {
    if (
      qz.printers &&
      typeof qz.printers.getDefault === "function" &&
      !qz.printers.__qzTraceWrappedGetDefault
    ) {
      const orig = qz.printers.getDefault.bind(qz.printers);
      qz.printers.__qzTraceWrappedGetDefault = true;
      qz.printers.getDefault = function () {
        qzTraceLine("api_printers_getDefault");
        return tracePromise("api_printers_getDefault", orig.apply(qz.printers, arguments));
      };
    }
  } catch (e) {
    qzTraceLine("wrap_printers_getDefault_skip", { message: e.message });
  }

  try {
    if (qz.configs && typeof qz.configs.create === "function" && !qz.configs.__qzTraceWrappedCreate) {
      const orig = qz.configs.create.bind(qz.configs);
      qz.configs.__qzTraceWrappedCreate = true;
      qz.configs.create = function () {
        qzTraceLine("api_configs_create", { argCount: arguments.length });
        try {
          const cfg = orig.apply(qz.configs, arguments);
          qzTraceLine("api_configs_create_done", { promise: "sync" });
          return cfg;
        } catch (e) {
          qzTraceLine("api_configs_create", {
            promise: "rejected",
            errorMessage: e && e.message,
          });
          throw e;
        }
      };
    }
  } catch (e) {
    qzTraceLine("wrap_configs_create_skip", { message: e.message });
  }

  try {
    if (typeof qz.print === "function" && !qz.__qzTraceWrappedPrint) {
      const orig = qz.print.bind(qz);
      qz.__qzTraceWrappedPrint = true;
      qz.print = function () {
        qzTraceLine("api_print", { argCount: arguments.length });
        return tracePromise("api_print", orig.apply(qz, arguments));
      };
    }
  } catch (e) {
    qzTraceLine("wrap_print_skip", { message: e.message });
  }

  qzTraceLine("runtime_trace_installed");
}

function loadQZInternal() {
  console.log("[QZ] loading library");

  return (async () => {
    if (typeof qz !== "undefined" && qz && qz.websocket) {
      installQzRuntimeTrace();
      return;
    }

    let scriptEl = document.querySelector('script[src*="gz-shim"]');
    if (!scriptEl) {
      scriptEl = document.createElement("script");
      scriptEl.src = QZ_TRAY_SCRIPT_SRC;
      scriptEl.async = true;
      document.head.appendChild(scriptEl);
      await new Promise((resolve, reject) => {
        scriptEl.onload = () => resolve();
        scriptEl.onerror = () => reject(new Error("QZ script load error"));
      });
    } else {
      await new Promise((resolve, reject) => {
        if (typeof qz !== "undefined" && qz && qz.websocket) {
          resolve();
          return;
        }
        scriptEl.addEventListener("load", () => resolve(), { once: true });
        scriptEl.addEventListener("error", () => reject(new Error("QZ script load error")), {
          once: true,
        });
        setTimeout(resolve, 0);
      });
    }

    const deadline = Date.now() + 15000;
    while (typeof qz === "undefined" || !qz || !qz.websocket) {
      if (Date.now() > deadline) {
        throw new Error("GZ no está disponible");
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    installQzRuntimeTrace();
  })();
}

/**
 * Carga gz-shim.js si hace falta y espera a que exista qz.websocket.
 */
export function loadQZ() {
  if (typeof qz !== "undefined" && qz && qz.websocket) {
    installQzRuntimeTrace();
    return Promise.resolve();
  }
  if (!qzLibraryReadyPromise) {
    qzLibraryReadyPromise = loadQZInternal().catch((err) => {
      qzLibraryReadyPromise = null;
      console.log("[QZ STATE] library load failed", err && err.message ? err.message : err);
      throw err;
    });
  }
  return qzLibraryReadyPromise;
}

/** Alias legado (ventas públicas / otras pantallas). */
export const loadQZTray = loadQZ;

async function qzConnectRunner() {
  qzConnectRunnerInvocations += 1;
  console.log("[QZ STATE] connect runner invocation", qzConnectRunnerInvocations);

  await loadQZ();
  if (typeof qz === "undefined" || !qz || !qz.websocket) {
    throw new Error("GZ no está disponible");
  }

  if (qz.websocket.isActive()) {
    console.log("[QZ STATE] websocket active");
    console.log("[QZ] websocket already active");
    return;
  }

  console.log("[QZ STATE] websocket closed");

  console.log("[QZ STATE] reconnect requested");
  console.log("[QZ] websocket connecting");
  try {
    await qz.websocket.connect();
    console.log("[QZ STATE] websocket active");
    console.log("[QZ] websocket connected");
  } catch (error) {
    console.log("[QZ STATE] websocket connect failed", error && error.message ? error.message : error);
    throw error;
  }
}

/**
 * Serializa conexiones: loadQZ -> connect.
 * Un intento fallido no bloquea los siguientes (.catch vacío entre pasos).
 */
export function qzConnect() {
  console.log("[QZ STATE] qzConnect queued");
  qzConnectChain = qzConnectChain.catch(() => {}).then(() => qzConnectRunner());
  return qzConnectChain;
}

/**
 * Impresora Zebra GK420t si existe; si no, impresora por defecto.
 * @param {{ forceRaw?: boolean }} [options]
 */
export async function qzGetPrinterConfig(options) {
  let printerName;
  try {
    const printers = await qz.printers.find("GK420t");
    if (printers && printers.length > 0) {
      printerName = printers[0];
    } else {
      printerName = await qz.printers.getDefault();
    }
  } catch (e) {
    printerName = await qz.printers.getDefault();
  }

  const forceRaw = options && options.forceRaw;
  const config = forceRaw
    ? qz.configs.create(printerName, { forceRaw: true })
    : qz.configs.create(printerName);
  return config;
}

/** Solo impresora por defecto (tickets / ESC-POS). */
export async function qzGetPrinterConfigDefault() {
  const printerName = await qz.printers.getDefault();
  return qz.configs.create(printerName);
}

// ============================================================================
// Generación de ZPL
// ============================================================================

export function cleanZplText(v) {
  if (!v) return "";
  let s = v.toString();
  s = s.replace(/[\^~\\]/g, " ");
  s = s
    .replace(/[áÁ]/g, "a")
    .replace(/[éÉ]/g, "e")
    .replace(/[íÍ]/g, "i")
    .replace(/[óÓ]/g, "o")
    .replace(/[úÚ]/g, "u")
    .replace(/ñ/g, "n")
    .replace(/Ñ/g, "N");
  return s;
}

export function buildZplForSingleLabel(sku, productName, color, size, qrData) {
  const sSku = cleanZplText(sku);
  const sName = cleanZplText(productName);
  const sColor = cleanZplText(color);
  const sSize = cleanZplText(size);
  const sQr = cleanZplText(qrData);

  const nameShort = sName.slice(0, 20);
  const colorSizeShort = (sColor + " " + sSize).trim().slice(0, 20);

  return (
    `^XA
^PW648
^LL160
^LH0,0

^FO24,20^BQN,2,4
^FDLA,${sQr}^FS

^FO120,30^A0N,18,18^FD${sSku}^FS
^FO120,64^A0N,48,44^FD${nameShort}^FS
^FO120,104^A0N,40,36^FD${colorSizeShort}^FS

^XZ`
  ).trim();
}

export function buildZplForDoubleLabel(sku, productName, color, size, qrData) {
  const sSku = cleanZplText(sku);
  const sName = cleanZplText(productName);
  const sColor = cleanZplText(color);
  const sSize = cleanZplText(size);
  const sQr = cleanZplText(qrData);

  const nameShort = sName.slice(0, 20);
  const colorSizeShort = (sColor + " " + sSize).trim().slice(0, 20);

  return (
    `^XA
^PW648
^LL160
^LH0,0

^FX ----- ETIQUETA IZQUIERDA -----
^FO24,20^BQN,2,4
^FDLA,${sQr}^FS

^FO120,30^A0N,18,18^FD${sSku}^FS
^FO120,64^A0N,48,44^FD${nameShort}^FS
^FO120,104^A0N,40,36^FD${colorSizeShort}^FS

^FX ----- ETIQUETA DERECHA -----
^FO360,20^BQN,2,4
^FDLA,${sQr}^FS

^FO456,30^A0N,18,18^FD${sSku}^FS
^FO456,64^A0N,48,44^FD${nameShort}^FS
^FO456,104^A0N,40,36^FD${colorSizeShort}^FS

^XZ`
  ).trim();
}

// ============================================================================
// Impresión de etiquetas
// ============================================================================

export async function printProductLabelsZebra(sku, productName, color, size, copies, qrDataOverride) {
  copies = parseInt(copies, 10);
  if (!copies || copies < 1) {
    console.warn("Cantidad de copias inválida:", copies);
    return;
  }

  const qrData = qrDataOverride || sku;

  try {
    await qzConnect();
    const cfg = await qzGetPrinterConfig();

    const jobs = [];

    const totalLabels = copies;
    const pairs = Math.floor(totalLabels / 2);
    const remainder = totalLabels % 2;

    const zplDouble = buildZplForDoubleLabel(sku, productName, color, size, qrData);

    for (let i = 0; i < pairs; i++) {
      jobs.push({
        type: "raw",
        format: "command",
        data: zplDouble,
      });
    }

    if (remainder === 1) {
      const zplSingle = buildZplForSingleLabel(sku, productName, color, size, qrData);
      jobs.push({
        type: "raw",
        format: "command",
        data: zplSingle,
      });
    }

    if (jobs.length > 0) {
      console.log("[QZ] print requested");
      await qz.print(cfg, jobs);
      console.log("[QZ] print jobs sent", copies);
    }
  } catch (err) {
    console.error("Error imprimiendo etiquetas Zebra:", err);

    let errorMessage = "No se pudo imprimir la etiqueta en la Zebra.";

    if (err.message && err.message.includes("GZ agent")) {
      errorMessage += "\n\nNo se pudo conectar con GZ. Verificá que gz-agent.exe esté corriendo en esta PC.";
    } else {
      errorMessage +=
        "\n\nVerifica que:\n- gz-agent.exe esté corriendo en esta PC\n- La impresora esté conectada y aparezca en Windows";
    }

    alert(errorMessage);
  }
}
