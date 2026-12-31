// admin/clothing-label.js
// Etiqueta de ROPA: rollo 5 x 2,5 cm, dos por fila, diseño vertical con precio.
// Calzado y Otros siguen con los diseños de labels.js / qz-printing.js.
import { qzConnect, qzGetPrinterConfig, cleanZplText } from "./qz-printing.js?v=m260607";

// Zebra GK420t: 203 dpi = 8 puntos por mm.
const ROW_WIDTH = 832; // ancho máximo del cabezal; la impresora centra la fila en el rollo
const LABEL_LENGTH = 400; // 50 mm: alto de la etiqueta una vez girada
const LABEL_WIDTH = 200; // 25 mm: ancho de la etiqueta una vez girada
const GAP = 24; // 3 mm entre las dos etiquetas de la fila
const LEFT_X = (ROW_WIDTH - 2 * LABEL_LENGTH - GAP) / 2;
const RIGHT_X = LEFT_X + LABEL_LENGTH + GAP;
const MARGIN = 10;
const QR_MODULE = 6;
const QR_SIZE = 21 * QR_MODULE; // los códigos numéricos de 6 cifras entran en un QR de 21 módulos
const QR_Y_OFFSET = 10; // ^BQ imprime 10 puntos más abajo de lo que indica ^FO

export function isClothing(category) {
  return String(category || "").trim().toLowerCase() === "ropa";
}

export function formatLabelPrice(price) {
  const n = Math.round(Number(price));
  if (!Number.isFinite(n) || n <= 0) return "";
  return "$" + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Línea centrada y girada 90°. `top` es la distancia al borde superior de la etiqueta ya girada. */
function textLine(x0, top, height, maxWidth, text) {
  if (!text) return "";
  const usable = LABEL_WIDTH - 2 * MARGIN;
  // Los textos largos se angostan para no pasarse del borde (la fuente 0 ocupa ~0,6 del ancho pedido).
  const width = Math.min(maxWidth, Math.floor(usable / (text.length * 0.6)));
  const x = x0 + LABEL_LENGTH - top - height;
  return `^FO${x},${MARGIN}^A0R,${height},${width}^FB${usable},1,0,C^FD${text}^FS`;
}

function labelFragment(item, x0) {
  const qrTop = 66;
  const qrX = x0 + LABEL_LENGTH - qrTop - QR_SIZE;
  const qrY = (LABEL_WIDTH - QR_SIZE) / 2 - QR_Y_OFFSET;
  return [
    textLine(x0, 16, 46, 46, cleanZplText(item.productName).trim()),
    `^FO${qrX},${qrY}^BQN,2,${QR_MODULE}^FDLA,${cleanZplText(item.qrData)}^FS`,
    textLine(x0, 206, 34, 34, cleanZplText(item.color).trim()),
    textLine(x0, 246, 66, 66, cleanZplText(item.size).trim()),
    textLine(x0, 332, 52, 50, formatLabelPrice(item.price)),
  ].filter(Boolean).join("\n");
}

/** Una fila del rollo. `right` puede ser null si sobra una etiqueta. */
export function buildClothingRowZpl(left, right) {
  return `^XA^PW${ROW_WIDTH}^LL${LABEL_WIDTH}^LH0,0^MD30^PR2,2
${labelFragment(left, LEFT_X)}
${right ? labelFragment(right, RIGHT_X) : ""}
^XZ`;
}

/** Precio de lista actual por variante. Se lee al imprimir: el de la pantalla puede haber quedado viejo. */
async function fetchPrices(supabase, items) {
  const ids = [...new Set(items.map((i) => i.variantId))];
  const { data, error } = await supabase.from("product_variants").select("id, price").in("id", ids);
  if (error) throw error;
  return new Map((data || []).map((v) => [String(v.id), v.price]));
}

/**
 * Imprime etiquetas de ropa: una entrada por etiqueta física, de a dos por fila.
 * Devuelve false si se canceló porque falta el precio. Los errores los maneja quien llama.
 * @param {object} supabase cliente ya autenticado
 * @param {{variantId:string,productName:string,color:string,size:string,qrData:string}[]} labels
 */
export async function printClothingLabels(supabase, labels) {
  if (!labels || labels.length === 0) return false;
  const prices = await fetchPrices(supabase, labels);
  const items = labels.map((l) => ({ ...l, price: prices.get(String(l.variantId)) }));
  const missing = [...new Set(
    items.filter((i) => !formatLabelPrice(i.price)).map((i) => `${i.productName} ${i.color}`.trim())
  )];
  if (missing.length > 0 && !confirm(`Sin precio cargado: ${missing.join(", ")}.\n\n¿Imprimir igual, sin precio?`)) {
    return false;
  }

  await qzConnect();
  const cfg = await qzGetPrinterConfig({ forceRaw: true });
  const jobs = [];
  for (let i = 0; i < items.length; i += 2) {
    jobs.push({ type: "raw", format: "command", data: buildClothingRowZpl(items[i], items[i + 1] || null) });
  }
  await qz.print(cfg, jobs);
  return true;
}
