/**
 * Control previo a publicar el admin (Firebase Hosting): frena el deploy si en vivo hay
 * algo que la rama que se va a subir NO tiene (es decir, que se perdería).
 *
 * Corre solo como `predeploy` en firebase.json. A mano, desde la raíz del worktree:
 *   node --use-system-ca test/check-live-vs-branch.mjs [https://app.fylmoda.com.ar]
 *
 * Frena si:
 *  - HEAD no contiene origin/nj-main;
 *  - un archivo publicado difiere del local y esa versión no está en la historia de HEAD
 *    (la publicó otra rama, o se publicó sin commitear);
 *  - en vivo existe un archivo que otra rama tiene y HEAD no.
 *
 * Saltear (solo rollback o con autorización explícita del usuario):
 *   FYL_SKIP_LIVE_CHECK=1
 *
 * Límite: no detecta archivos publicados que nunca estuvieron en ninguna rama de git.
 * Nota: el 2026-12-11 un deploy desde una base incompleta borró PAU y el banner especial.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const BASE = (process.argv[2] || "https://app.fylmoda.com.ar").replace(/\/+$/, "");

if (process.env.FYL_SKIP_LIVE_CHECK === "1") {
  console.warn("AVISO: control contra producción SALTEADO (FYL_SKIP_LIVE_CHECK=1).");
  process.exit(0);
}

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function fail(message) {
  console.error(`\nPUBLICACIÓN FRENADA: ${message}`);
  process.exit(1);
}

let root;
try {
  root = git("rev-parse", "--show-toplevel").trim();
  process.chdir(root);
} catch {
  fail("esta carpeta no es un worktree de git. El admin solo se publica desde git.");
}

try {
  git("fetch", "--quiet", "origin");
} catch {
  fail("no se pudo hacer `git fetch origin`; no hay forma de saber si la rama está al día.");
}

try {
  git("merge-base", "--is-ancestor", "origin/nj-main", "HEAD");
} catch {
  fail("HEAD no contiene origin/nj-main. Integrá primero (git merge origin/nj-main).");
}

/** Solo archivos web que Firebase sirve tal cual. */
function isPublished(file) {
  if (!/\.(js|css|html|json)$/.test(file)) return false;
  if (file.includes("/") && !/^(admin|client|scripts)\//.test(file)) return false;
  return !/^(package.*\.json|firebase\.json|deploy\.js)$/.test(file);
}

/** Ignora fin de línea, BOM y el `?v=` del cache-bust. */
function normalize(text) {
  return text
    .replace(/\r/g, "")
    .replace(/^﻿/, "")
    .replace(/\?v=[A-Za-z0-9._-]+/g, "")
    .trim();
}

const listTree = (ref) => git("ls-tree", "-r", "-z", "--name-only", ref).split("\0").filter(Boolean);

const headFiles = new Set(listTree("HEAD").filter(isPublished));

// Archivos que existen en otras ramas y no en HEAD: si están en vivo, se perderían.
const otherFiles = new Set();
const refs = git(
  "for-each-ref",
  "--sort=-committerdate",
  "--count=40",
  "--format=%(refname)",
  "refs/heads",
  "refs/remotes/origin",
)
  .split("\n")
  .filter(Boolean);
for (const ref of refs) {
  for (const file of listTree(ref)) {
    if (isPublished(file) && !headFiles.has(file)) otherFiles.add(file);
  }
}

/** Contenido publicado, o null si ese archivo no está publicado. */
async function fetchLive(file) {
  const url = `${BASE}/${file.split("/").map(encodeURIComponent).join("/")}`;
  const res = await fetch(url, { redirect: "manual", headers: { "cache-control": "no-cache" } });
  if (res.status >= 300 && res.status < 400) return null;
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  // El rewrite "**" devuelve catalogo.html para lo que no existe.
  if (!file.endsWith(".html") && (res.headers.get("content-type") || "").includes("text/html")) return null;
  if (file.endsWith(".html") && file !== "catalogo.html" && body.includes("catalog-only public-catalog")) {
    return null;
  }
  return normalize(body);
}

/**
 * Primer commit de `range` cuya versión de `file` es igual a la publicada.
 * `--full-history`: sin eso git omite versiones que sí están en la rama cuando dos PR
 * tocaron el mismo archivo y el merge se quedó con una (PR 65 y 66, publications.js).
 */
function findCommit(file, live, range) {
  const commits = git("log", ...range, "--full-history", "--format=%H", "--max-count=300", "--", file)
    .split("\n")
    .filter(Boolean);
  for (const commit of commits) {
    try {
      if (normalize(git("show", `${commit}:${file}`)) === live) return commit;
    } catch {
      // El archivo fue borrado en ese commit.
    }
  }
  return null;
}

const problems = [];
const queue = [...headFiles, ...otherFiles];
let checked = 0;

async function worker() {
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    let live;
    try {
      live = await fetchLive(file);
    } catch (err) {
      problems.push(`${file}: no se pudo leer en vivo (${err.message})`);
      continue;
    }
    if (live === null) continue;
    checked += 1;
    const local = path.join(root, file);
    if (headFiles.has(file) && existsSync(local) && normalize(readFileSync(local, "utf8")) === live) continue;
    if (findCommit(file, live, ["HEAD"])) continue; // Versión anterior de esta misma rama.
    const commit = findCommit(file, live, ["--all"]);
    if (!commit) {
      problems.push(`${file}: la versión en vivo no está en ningún commit`);
      continue;
    }
    const branches = git("branch", "-a", "--contains", commit, "--format=%(refname:short)")
      .split("\n")
      .filter(Boolean)
      .slice(0, 3)
      .join(", ");
    problems.push(`${file}: en vivo está ${commit.slice(0, 7)} (${branches}), que HEAD no tiene`);
  }
}

console.log(`Comparando ${BASE} con ${git("rev-parse", "--short", "HEAD").trim()}...`);
await Promise.all(Array.from({ length: 8 }, worker));

if (checked === 0) fail(`no se pudo comparar ningún archivo contra ${BASE}.`);

if (problems.length > 0) {
  console.error(`\nEn vivo hay ${problems.length} cosa(s) que este deploy pisaría:`);
  for (const problem of problems.sort()) console.error(`  - ${problem}`);
  fail("integrá esas ramas antes de publicar. Ver .cursor/rules/FYL-NJ-Deploy-No-Pisar.mdc.");
}

console.log(`OK: ${checked} archivos publicados, ninguno se pierde con este deploy.`);
