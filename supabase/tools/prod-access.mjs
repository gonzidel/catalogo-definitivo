// Acceso a producción (fyl-core) desde un worktree/rama, sin pedir credenciales al usuario.
// Reglas de uso: .cursor/rules/FYL-Prod-Access-Worktrees.mdc. Nunca imprimir claves ni tokens.
//
// Lectura (permitida sin aprobación):
//   import { restGet } from "./prod-access.mjs";
//   const charts = await restGet("size_charts?select=id,name");
// Mutación vía RPC admin (SOLO con aprobación explícita del usuario sobre el SQL/payload exacto):
//   import { adminRpc } from "./prod-access.mjs";
//   await adminRpc("rpc_admin_save_size_chart", { ... });
import fs from "node:fs";
import path from "node:path";

const BASE_REPO = process.env.FYL_BASE_REPO || "E:/PROYECTOS/CATALOGO DEFINITIVO";
// super_admin dueño del negocio (public.admins.role = 'super_admin').
const OWNER_USER_ID = process.env.FYL_OWNER_USER_ID || "771a9a9c-e703-4443-819f-05b0eab736be";

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(\w+)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

function config() {
  const backend = readEnv(path.join(BASE_REPO, "backend", ".env"));
  const frontend = readEnv(path.join(BASE_REPO, ".env.local"));
  const url = backend.SUPABASE_URL;
  const serviceKey = backend.SUPABASE_SERVICE_KEY; // sb_secret_...
  const anonKey = frontend.SUPABASE_ANON_KEY;
  if (!url || !serviceKey || !anonKey) throw new Error("Faltan SUPABASE_URL / SUPABASE_SERVICE_KEY / SUPABASE_ANON_KEY en la carpeta base.");
  return { url, serviceKey, anonKey };
}

async function json(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** GET paginado de solo lectura con la clave de servicio (PostgREST corta en 1000 filas). */
export async function restGet(query) {
  const { url, serviceKey } = config();
  let out = [];
  for (let offset = 0; ; offset += 1000) {
    const response = await fetch(`${url}/rest/v1/${query}`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Range: `${offset}-${offset + 999}`, "Range-Unit": "items" },
    });
    if (!response.ok) throw new Error(`GET ${query.split("?")[0]} -> ${response.status}`);
    const page = await response.json();
    out = out.concat(page);
    if (page.length < 1000) break;
  }
  return out;
}

let cachedToken = null;

/** Sesión del super_admin (magic link generado con la clave de servicio; no envía mail). */
async function adminAccessToken() {
  if (cachedToken) return cachedToken;
  const { url, serviceKey, anonKey } = config();
  const admin = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };
  const user = await json(await fetch(`${url}/auth/v1/admin/users/${OWNER_USER_ID}`, { headers: admin }));
  if (!user?.email) throw new Error("No se pudo leer el super_admin.");
  const link = await json(
    await fetch(`${url}/auth/v1/admin/generate_link`, { method: "POST", headers: admin, body: JSON.stringify({ type: "magiclink", email: user.email }) })
  );
  if (!link?.hashed_token) throw new Error("generate_link falló.");
  const session = await json(
    await fetch(`${url}/auth/v1/verify`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "magiclink", token_hash: link.hashed_token }),
    })
  );
  if (!session?.access_token) throw new Error("verify falló.");
  cachedToken = session.access_token;
  return cachedToken;
}

/** RPC como super_admin (mismo camino que el editor del admin). Usar solo con aprobación del usuario si muta datos. */
export async function adminRpc(fn, body) {
  const { url, anonKey } = config();
  const token = await adminAccessToken();
  const response = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: anonKey, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await json(response);
  if (!response.ok) throw new Error(`RPC ${fn} -> ${response.status} ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}
