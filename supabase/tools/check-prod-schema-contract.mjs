#!/usr/bin/env node
/**
 * Verifica que fyl-core tenga las columnas/funciones del contrato
 * (supabase/schema-contract.json).
 *
 * Uso (desde la raíz del repo):
 *   npm run check:prod-schema
 *
 * Obligatorio antes de aplicar en prod un CREATE OR REPLACE FUNCTION que
 * lea columnas de tablas (ver .cursor/rules/FYL-Supabase-Production-Safety.mdc).
 *
 * Credencial: Management API via Windows Credential Manager
 * (Supabase CLI:supabase) o SUPABASE_ACCESS_TOKEN. Solo lectura.
 * Nunca imprime el token.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const PROJECT = process.env.FYL_SUPABASE_PROJECT_REF || "dtfznewwvsadkorxwzft";
const CONTRACT_PATH = path.join(ROOT, "supabase", "schema-contract.json");

function readToken() {
  if (process.env.SUPABASE_ACCESS_TOKEN?.startsWith("sbp_")) {
    return process.env.SUPABASE_ACCESS_TOKEN.trim();
  }
  const ps1 = `
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public class CredReadUtf8Schema {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags; public uint Type; public IntPtr TargetName; public IntPtr Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public uint CredentialBlobSize;
    public IntPtr CredentialBlob; public uint Persist; public uint AttributeCount; public IntPtr Attributes;
    public IntPtr TargetAlias; public IntPtr UserName;
  }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool CredFree(IntPtr buffer);
  public static string Read(string target) {
    IntPtr p;
    if (!CredRead(target, 1, 0, out p)) return null;
    try {
      var c = Marshal.PtrToStructure<CREDENTIAL>(p);
      if (c.CredentialBlob == IntPtr.Zero || c.CredentialBlobSize == 0) return "";
      var bytes = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, bytes, 0, (int)c.CredentialBlobSize);
      return Encoding.UTF8.GetString(bytes).TrimEnd('\\0');
    } finally { CredFree(p); }
  }
}
"@
foreach ($t in @('Supabase CLI:supabase','Supabase CLI','supabase')) {
  $v = [CredReadUtf8Schema]::Read($t)
  if ($v -and $v.StartsWith('sbp_')) { Write-Output $v; exit 0 }
}
Write-Output 'NO_TOKEN'
`;
  const tmp = path.join(ROOT, "tmp-schema-cred.ps1");
  fs.writeFileSync(tmp, ps1);
  try {
    const token = execFileSync("powershell", ["-NoProfile", "-File", tmp], {
      encoding: "utf8",
    }).trim();
    return token.startsWith("sbp_") ? token : null;
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

async function sqlQuery(token, query) {
  const r = await fetch(
    `https://api.supabase.com/v1/projects/${PROJECT}/database/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query }),
    }
  );
  const text = await r.text();
  if (!r.ok) throw new Error(`Management API ${r.status}: ${text.slice(0, 400)}`);
  return JSON.parse(text);
}

function loadContract() {
  const raw = JSON.parse(fs.readFileSync(CONTRACT_PATH, "utf8"));
  return {
    columns: raw.columns || [],
    functions: raw.functions || [],
  };
}

async function main() {
  const contract = loadContract();
  const token = readToken();
  if (!token) {
    console.error(
      "check:prod-schema: no hay token Management API (SUPABASE_ACCESS_TOKEN o CredManager 'Supabase CLI:supabase')."
    );
    process.exit(2);
  }

  const missing = [];

  for (const col of contract.columns) {
    const schema = col.schema || "public";
    const rows = await sqlQuery(
      token,
      `select 1 as ok
       from information_schema.columns
       where table_schema = '${schema.replace(/'/g, "''")}'
         and table_name = '${col.table.replace(/'/g, "''")}'
         and column_name = '${col.column.replace(/'/g, "''")}'
       limit 1`
    );
    if (!rows?.length) {
      missing.push(
        `COLUMNA ${schema}.${col.table}.${col.column} — ${col.why || ""}`
      );
    } else {
      console.log(`OK  ${schema}.${col.table}.${col.column}`);
    }
  }

  for (const fn of contract.functions) {
    const sig = fn.signature.replace(/'/g, "''");
    try {
      const rows = await sqlQuery(
        token,
        `select to_regprocedure('${sig}') is not null as ok`
      );
      if (!rows?.[0]?.ok) {
        missing.push(`FUNCIÓN ${fn.signature} — ${fn.why || ""}`);
      } else {
        console.log(`OK  ${fn.signature}`);
      }
    } catch (e) {
      missing.push(
        `FUNCIÓN ${fn.signature} — ${fn.why || ""} (${String(e.message || e).slice(0, 120)})`
      );
    }
  }

  if (missing.length) {
    console.error("\nFALTAN en fyl-core (NO aplicar RPCs que las usen):");
    for (const m of missing) console.error(`  - ${m}`);
    console.error(
      "\nAgregar la migración DDL faltante o incluir ADD COLUMN IF NOT EXISTS en la misma migración que el CREATE FUNCTION."
    );
    process.exit(1);
  }

  console.log("\nContrato de esquema OK.");
}

main().catch((err) => {
  const msg = String(err?.message || err);
  // regprocedure inválido → función ausente
  if (/regprocedure|does not exist|42883/i.test(msg)) {
    console.error("FALTAN funciones del contrato (regprocedure):", msg.slice(0, 300));
    process.exit(1);
  }
  console.error(msg);
  process.exit(2);
});
