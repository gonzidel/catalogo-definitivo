// Genera docs/FYL_FIT_TABLAS_DIMENSIONALES_V2.2.md desde el motor V2.2.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDimensionalMasterTables, ENGINE_ID } from "../admin/fit-analyzer-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.join(__dirname, "..", "docs", "FYL_FIT_TABLAS_DIMENSIONALES_V2.2.md");

const t = buildDimensionalMasterTables();
const sizes = Object.keys(t.foot_cm.C)
  .map(Number)
  .sort((a, b) => a - b);

function row(cells) {
  return `| ${cells.join(" | ")} |`;
}

function fmt(n) {
  return (Math.round(Number(n) * 10) / 10).toFixed(1);
}

const md = [];
md.push("# Tablas dimensionales FYL V2.2 (generadas por el motor)");
md.push("");
md.push(
  `Clasificación: **TÉCNICA VERIFICADA** (valores emitidos por \`buildDimensionalMasterTables()\` / \`${ENGINE_ID}\`).`
);
md.push("");
md.push("Fuente: `admin/fit-analyzer-engine.js`. No son filas de `size_charts` (Mercado Libre).");
md.push(
  "La asignación a producto persiste `product_fit_assignments.profile_code` (A–D) y opcionalmente `fit_reusable_configs`."
);
md.push("EUR/BRA en los nombres son **orientativos**. Conservan talles originales de fábrica.");
md.push("");
md.push("## Identificación");
md.push("");
md.push(row(["Código", "Nombre canónico", "Offset vs C", "Shift sugerido (no renumera con flag off)"]));
md.push(row(["---", "---", "---:", "---:"]));
for (const tab of t.tables) {
  md.push(row([tab.code, tab.table_name, String(tab.dimensional_offset_vs_c), String(tab.suggested_shift)]));
}
md.push("");
md.push("## Longitud del pie (cm)");
md.push("");
md.push(row(["Talle", "A", "B", "C", "D"]));
md.push(row(["---:", "---:", "---:", "---:", "---:"]));
for (const s of sizes) {
  md.push(
    row([String(s), fmt(t.foot_cm.A[s]), fmt(t.foot_cm.B[s]), fmt(t.foot_cm.C[s]), fmt(t.foot_cm.D[s])])
  );
}
md.push("");
md.push("## Base útil central esperada — cerrado (pie + 1,0 cm)");
md.push("");
md.push(row(["Talle", "A", "B", "C", "D"]));
md.push(row(["---:", "---:", "---:", "---:", "---:"]));
for (const s of sizes) {
  md.push(
    row([
      String(s),
      fmt(t.useful_center_cm.cerrado.A[s]),
      fmt(t.useful_center_cm.cerrado.B[s]),
      fmt(t.useful_center_cm.cerrado.C[s]),
      fmt(t.useful_center_cm.cerrado.D[s]),
    ])
  );
}
md.push("");
md.push("## Base útil central esperada — abierto (pie + 1,4 cm)");
md.push("");
md.push(row(["Talle", "A", "B", "C", "D"]));
md.push(row(["---:", "---:", "---:", "---:", "---:"]));
for (const s of sizes) {
  md.push(
    row([
      String(s),
      fmt(t.useful_center_cm.abierto.A[s]),
      fmt(t.useful_center_cm.abierto.B[s]),
      fmt(t.useful_center_cm.abierto.C[s]),
      fmt(t.useful_center_cm.abierto.D[s]),
    ])
  );
}
md.push("");
md.push("## Rangos de clasificación — cerrado (discretos 1 mm, inclusivos)");
md.push("");
md.push(row(["Talle", "A", "B", "C", "D"]));
md.push(row(["---:", "---", "---", "---", "---"]));
for (const s of sizes) {
  const r = t.classification_ranges_cm.cerrado[s];
  md.push(
    row([
      String(s),
      `${fmt(r.A[0])}-${fmt(r.A[1])}`,
      `${fmt(r.B[0])}-${fmt(r.B[1])}`,
      `${fmt(r.C[0])}-${fmt(r.C[1])}`,
      `${fmt(r.D[0])}-${fmt(r.D[1])}`,
    ])
  );
}
md.push("");
md.push("## Rangos de clasificación — abierto (discretos 1 mm, inclusivos)");
md.push("");
md.push(row(["Talle", "A", "B", "C", "D"]));
md.push(row(["---:", "---", "---", "---", "---"]));
for (const s of sizes) {
  const r = t.classification_ranges_cm.abierto[s];
  md.push(
    row([
      String(s),
      `${fmt(r.A[0])}-${fmt(r.A[1])}`,
      `${fmt(r.B[0])}-${fmt(r.B[1])}`,
      `${fmt(r.C[0])}-${fmt(r.C[1])}`,
      `${fmt(r.D[0])}-${fmt(r.D[1])}`,
    ])
  );
}
md.push("");
md.push("## Equivalencias dimensionales respecto de C");
md.push("");
md.push("- A = C − 2 talles (pie de C(t−2)).");
md.push("- B = C − 1 talle.");
md.push("- C = referencia.");
md.push("- D = C + 1 talle.");
md.push("");
md.push("## Persistencia en la arquitectura");
md.push("");
md.push("| Capa | Qué guarda |");
md.push("|---|---|");
md.push(
  "| Motor JS (`FIT_V2` / `FOOT_LENGTH_BY_PROFILE`) | Números dimensionales; se regeneran en cada carga del admin |"
);
md.push(
  "| `fit_reusable_configs` (prod) | IDs UUID de perfiles A–D femeninos; **no** incluyen la grilla cm |"
);
md.push("| `product_fit_assignments.profile_code` | Asignación A–D al producto; sobrevive recarga/sesión |");
md.push("| `products.size_chart_id` | Solo guía ML; **no** se modifica al asignar calce FYL |");
md.push("");
md.push("IDs persistentes observados en prod (familia femenino):");
md.push("");
md.push("| Código | `fit_reusable_configs.code` | Nombre actual en prod |");
md.push("|---|---|---|");
md.push("| A | `fem-perfil-a` | Femenino perfil A (muy chico, −2) |");
md.push("| B | `fem-perfil-b` | Femenino perfil B (chico, −1) |");
md.push("| C | `fem-perfil-c` | Femenino perfil C (normal) |");
md.push("| D | `fem-perfil-d` | Femenino perfil D (grande) |");
md.push("");
md.push(
  "Nota: en prod, configs A/B aún tienen `numbering_policy=commercial_corrected` por defecto histórico; el admin con flag off fuerza `keep_original` al asignar desde la UI."
);
md.push("");
md.push("Generado automáticamente desde el motor; no editar a mano. Regenerar: `node scripts/generate-fit-v22-tables-doc.mjs`.");

fs.writeFileSync(outPath, md.join("\n"), "utf8");
console.log(`wrote ${outPath}`);
