/**
 * Edge Function: meli-chart
 *
 * Dos usos, ambos sin datos de ML en la respuesta:
 *  1) { domain_id: "MLA-SANDALS_AND_CLOGS" }  -> SOLO LECTURA. Guarda en public.meli_api_probe la
 *     estructura de la guía de talles del dominio (label meli_chart_spec_*).
 *  2) { process_pending: true }  -> crea en Mercado Libre las guías de talles que figuren como
 *     status = 'pending' en public.meli_size_charts (solicitudes aprobadas por SQL). La función NUNCA
 *     crea nada a partir de parámetros del llamador: sin solicitud aprobada, no hace nada. Tras crear,
 *     guarda ml_chart_id y el id de fila de ML de cada talle.
 *
 * Estructura (de /domains/MLA-SANDALS_AND_CLOGS/technical_specs?section=grids, 2026-10-27):
 *  - a nivel de guía: GENDER (id fijo) y BRAND; talle principal AR_SIZE.
 *  - por fila: AR_SIZE ("36 AR") y FOOT_LENGTH ("24 cm", obligatorio).
 * Solo se aceptan tablas de tipo largo_pie (ML pide el largo del pie).
 *
 * Límites: 20 consultas de lectura por hora. Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ML_API = "https://api.mercadolibre.com";
const DOMAIN_RE = /^MLA-[A-Z0-9_]{2,60}$/;

const GENDER_ML: Record<string, { id: string; name: string }> = {
  mujer: { id: "339665", name: "Mujer" },
  hombre: { id: "339666", name: "Hombre" },
  ninas: { id: "339668", name: "Niñas" },
  ninos: { id: "339667", name: "Niños" },
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function mlFetch(path: string, token: string, init?: RequestInit) {
  const res = await fetch(`${ML_API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  let input: any;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "json_invalido" });
  }

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data: tok } = await sb.from("meli_oauth_tokens").select("access_token, expires_at").limit(1).maybeSingle();
  if (!tok) return json(503, { error: "sin_token" });
  if (new Date(tok.expires_at).getTime() < Date.now() + 60_000) return json(503, { error: "token_vencido" });
  const token = tok.access_token as string;

  // ---- Uso 2: crear lo aprobado ----
  if (input?.process_pending === true) {
    const { data: pending } = await sb.from("meli_size_charts").select("*").eq("status", "pending").limit(3);
    const results: Array<Record<string, unknown>> = [];

    for (const row of pending ?? []) {
      const fail = async (msg: string, resp: unknown = null) => {
        await sb.from("meli_size_charts").update({ status: "error", error: msg.slice(0, 1000), ml_response: resp }).eq("id", row.id);
        results.push({ id: row.id, status: "error", error: msg.slice(0, 200) });
      };

      const { data: chart } = await sb.from("size_charts")
        .select("id, name, measure_type, version, archived_at").eq("id", row.size_chart_id).maybeSingle();
      if (!chart || chart.archived_at || chart.version !== row.size_chart_version) { await fail("tabla_cambio_o_archivada"); continue; }
      if (chart.measure_type !== "largo_pie" && chart.measure_type !== "largo_plantilla") { await fail("tipo_de_tabla_desconocido"); continue; }
      const { data: st } = await sb.from("meli_settings").select("insole_to_foot_cm").eq("id", true).maybeSingle();
      const offset = chart.measure_type === "largo_plantilla" ? Number(st?.insole_to_foot_cm ?? 1.5) : 0;
      const { data: rows } = await sb.from("size_chart_rows")
        .select("size_label, measure_cm, position").eq("size_chart_id", chart.id).order("position");
      if (!rows?.length || rows.some((r) => r.measure_cm == null)) { await fail("tabla_incompleta"); continue; }
      const g = GENDER_ML[row.gender];
      if (!g) { await fail("genero_invalido"); continue; }
      // ML pide el largo del PIE: si la tabla es de plantilla se resta el ajuste (una décima de precisión).
      const foot = (cm: unknown) => Math.round((Number(cm) - offset) * 10) / 10;
      if (rows.some((r) => !(foot(r.measure_cm) > 0))) { await fail("largo_de_pie_invalido"); continue; }

      const name = `${String(chart.name)} ${g.name}`.replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
      const body = {
        names: { MLA: name },
        domain_id: row.domain_id,
        site_id: "MLA",
        main_attribute: { attributes: [{ site_id: "MLA", id: "AR_SIZE" }] },
        attributes: [
          { id: "GENDER", values: [{ id: g.id, name: g.name }] },
          { id: "BRAND", values: [{ name: row.brand }] },
        ],
        rows: rows.map((r) => ({
          attributes: [
            { id: "AR_SIZE", values: [{ name: `${r.size_label} AR` }] },
            { id: "FOOT_LENGTH", values: [{ name: `${foot(r.measure_cm)} cm` }] },
          ],
        })),
      };

      const res = await mlFetch("/catalog/charts", token, { method: "POST", body: JSON.stringify(body) });
      await sb.from("meli_api_probe").insert({
        label: "meli_chart_create", request: JSON.stringify(body), status: res.status, body: res.body,
      });
      if (res.status < 200 || res.status >= 300 || !res.body?.id) {
        await fail(`ml_${res.status}`, res.body);
        continue;
      }

      // Id de fila de ML por talle: se busca por AR_SIZE ("36 AR"); si no, por orden.
      const mlRows: Record<string, string> = {};
      const respRows: any[] = Array.isArray(res.body.rows) ? res.body.rows : [];
      rows.forEach((r, i) => {
        const hit = respRows.find((rr) =>
          (rr.attributes ?? []).some((a: any) => a.id === "AR_SIZE" && (a.values ?? []).some((v: any) => v.name === `${r.size_label} AR`))
        ) ?? respRows[i];
        if (hit?.id) mlRows[String(r.size_label)] = String(hit.id);
      });
      await sb.from("meli_size_charts").update({
        status: "created", ml_chart_id: String(res.body.id), ml_rows: mlRows, ml_response: res.body, error: null,
      }).eq("id", row.id);
      results.push({ id: row.id, status: "created", ml_chart_id: String(res.body.id), rows: Object.keys(mlRows).length });
    }
    return json(200, { ok: true, processed: results.length, results });
  }

  // ---- Uso 1: solo lectura ----
  const domain = String(input?.domain_id ?? "");
  if (!DOMAIN_RE.test(domain)) return json(400, { error: "domain_id_invalido" });
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await sb.from("meli_api_probe").select("id", { count: "exact", head: true })
    .like("label", "meli_chart_spec_%").gte("created_at", since);
  if ((count ?? 0) >= 20 * 3) return json(429, { error: "limite_por_hora" });

  const calls = [
    { label: "meli_chart_spec_active_domains", path: "/catalog/charts/MLA/configurations/active_domains" },
    { label: "meli_chart_spec_grids", path: `/domains/${domain}/technical_specs?section=grids` },
    { label: "meli_chart_spec_domain", path: `/domains/${domain}/technical_specs` },
  ];
  const out = [];
  for (const c of calls) {
    const r = await mlFetch(c.path, token);
    out.push({ label: c.label, request: c.path, status: r.status, body: r.body });
  }
  const { error } = await sb.from("meli_api_probe").insert(out);
  if (error) return json(500, { error: "guardado_fallido" });
  return json(200, { ok: true, statuses: out.map((r) => r.status) });
});
