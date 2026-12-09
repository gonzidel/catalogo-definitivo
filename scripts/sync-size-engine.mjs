/**
 * Copia supabase/functions/_shared/size-engine.js -> admin/size-engine.js
 * con encabezado "GENERADO, no editar".
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "supabase", "functions", "_shared", "size-engine.js");
const dest = path.join(root, "admin", "size-engine.js");

const body = fs.readFileSync(src, "utf8");
const header = `/**\n * GENERADO por scripts/sync-size-engine.mjs — no editar a mano.\n * Fuente: supabase/functions/_shared/size-engine.js\n */\n`;
fs.writeFileSync(dest, header + body);
console.log(`synced ${path.relative(root, src)} -> ${path.relative(root, dest)}`);
