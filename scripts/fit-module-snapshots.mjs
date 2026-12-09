/**
 * Genera HTML estático de capturas del analizador (desktop + mobile)
 * a partir del motor local. No requiere auth ni Supabase.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUSINESS_CASES,
  analyzeFit,
  catalogFromFemaleSeed,
} from "../admin/fit-analyzer-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, "..", "docs", "assets", "fit-module-fases-2-3");
fs.mkdirSync(outDir, { recursive: true });

const catalog = catalogFromFemaleSeed();

function caseBlock(c) {
  const result = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "cerrado",
      baseType: c.base_type,
      methodCode: "plantilla_interna",
      measurements: [{ size_label: c.size_label, measure_cm: c.measure_cm }],
    },
    catalog
  );
  const rows = result.rows
    .map(
      (r) =>
        `<tr><td>${r.size_label}</td><td>${r.measure_cm}</td><td>${r.ref_cm ?? "—"}</td><td>${
          r.dev_cm ?? "—"
        }</td><td>${r.row_status}</td></tr>`
    )
    .join("");
  return `
  <article class="card">
    <h2>${c.id}</h2>
    <p class="note">${c.note}</p>
    <p><strong>Entrada:</strong> talle ${c.size_label} · ${c.measure_cm} cm · base ${c.base_type}</p>
    <p><strong>Perfil sugerido:</strong> ${result.auto_profile_code || "— (manual)"} · shift ${
      result.auto_suggested_shift ?? "—"
    } · refs ${result.reference_status}</p>
    <table>
      <thead><tr><th>Talle</th><th>Medida</th><th>Ref</th><th>Δ</th><th>Estado</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="warn">${(result.warnings || []).join(" · ") || "Sin advertencias"}</p>
  </article>`;
}

function page(title, widthClass, body) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${title}</title>
<style>
  body{margin:0;font-family:system-ui,sans-serif;background:#f5f5f5;color:#222}
  .frame{margin:0 auto;background:#fff;min-height:100vh;box-shadow:0 0 0 1px #eee}
  .desktop{max-width:960px;padding:24px}
  .mobile{max-width:390px;padding:14px}
  h1{font-size:22px;margin:0 0 8px}
  .sub{color:#666;font-size:13px;margin-bottom:16px}
  .tabs{display:flex;gap:6px;margin-bottom:14px}
  .tabs span{padding:8px 12px;border-radius:8px;border:1px solid #ddd;font-size:13px}
  .tabs .on{background:#333;color:#fff;border-color:#333}
  .card{border:1px solid #eee;border-radius:10px;padding:12px;margin-bottom:12px}
  .card h2{font-size:15px;margin:0 0 6px}
  .note{color:#666;font-size:13px}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{padding:6px;border-bottom:1px solid #f0f0f0;text-align:left}
  .warn{font-size:12px;color:#92400e}
  .ui-mock label{display:block;font-size:12px;font-weight:600;margin:8px 0 4px}
  .ui-mock .fake{border:1px solid #ccc;border-radius:6px;padding:8px;background:#fafafa}
  .grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}
  .mobile .grid{grid-template-columns:1fr}
</style>
</head>
<body>
<div class="frame ${widthClass}">
  <h1>Talles y calces — Analizador</h1>
  <p class="sub">Captura estática Fases 2–3 · semilla provisional femenina · ${new Date().toISOString().slice(0,10)}</p>
  <div class="tabs"><span class="on">Analizador</span><span>Tablas maestras</span><span>Historial</span><span>Tablas ML</span></div>
  <div class="ui-mock">
    <div class="grid">
      <div><label>Familia</label><div class="fake">Calzado femenino</div></div>
      <div><label>Abierto / cerrado</label><div class="fake">Cerrado</div></div>
      <div><label>Base</label><div class="fake">Individual / compartida según caso</div></div>
    </div>
  </div>
  ${body}
</div>
</body></html>`;
}

const casesHtml = BUSINESS_CASES.map(caseBlock).join("\n");
fs.writeFileSync(path.join(outDir, "analizador-desktop.html"), page("Analizador desktop", "desktop", casesHtml));
fs.writeFileSync(path.join(outDir, "analizador-mobile.html"), page("Analizador mobile", "mobile", casesHtml));

const masters = `<article class="card">
<h2>Referencia shoe femenina v1</h2>
<p class="note">37 medido = 24,0 cm; resto extrapolado +0,7. Estado provisional.</p>
<table><thead><tr><th>Talle</th><th>cm</th><th>Origen</th></tr></thead>
<tbody>
${catalog.shoeRows
  .map((r) => `<tr><td>${r.size_label}</td><td>${r.measure_cm}</td><td>${r.origin}</td></tr>`)
  .join("")}
</tbody></table>
</article>
<article class="card">
<h2>Perfiles A–D (bandas provisionales)</h2>
<table><thead><tr><th>Perfil</th><th>Banda</th><th>Shift</th></tr></thead>
<tbody>
<tr><td>A Muy chico</td><td>… −1,75</td><td>-2</td></tr>
<tr><td>B Chico</td><td>(−1,75 … −0,45]</td><td>-1</td></tr>
<tr><td>C Normal</td><td>(−0,45 … 0,70)</td><td>0</td></tr>
<tr><td>D Grande</td><td>[0,70 …</td><td>0</td></tr>
</tbody></table>
</article>`;

fs.writeFileSync(path.join(outDir, "maestras-desktop.html"), page("Maestras desktop", "desktop", masters));
fs.writeFileSync(path.join(outDir, "maestras-mobile.html"), page("Maestras mobile", "mobile", masters));

console.log("Snapshots written to", outDir);
