/**
 * Edge Function: wa-dispatch
 *
 * Despacha avisos encolados en public.wa_outbox (status='queued') hacia la API de YCloud
 * (WhatsApp Cloud API): avisos de vencimiento de pedidos, avisos de Mercado Libre al dueño (394) y mensajes a
 * clientas que dejaron de comprar (429, kind reactivacion_*). reactivacion_respuesta (432) es texto libre, no
 * plantilla: contesta el toque de "Pedir por WhatsApp", con la ventana de 24 h abierta.
 * NO la llama el navegador ni ningún cliente público — la dispara pg_cron vía rpc_wa_dispatch_trigger()
 * (net.http_post) con un secreto propio, no la firma de YCloud (esa es para wa-webhook).
 *
 * Mientras YCLOUD_API_KEY no esté configurada, o un canal no tenga status='connected' + phone_e164,
 * las filas correspondientes se DEJAN en 'queued' (no se marcan failed) para reintentarse solas.
 *
 * Cada fila se reclama de forma atómica (queued -> sending, migración 397) antes de enviarla, para que dos
 * invocaciones simultáneas no envíen el mismo aviso dos veces.
 *
 * Secrets requeridos: WA_DISPATCH_CRON_SECRET, YCLOUD_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const YCLOUD_MESSAGES_URL = "https://api.ycloud.com/v2/whatsapp/messages";
const BATCH_LIMIT = 20;
// Se leen más filas de las que se envían: las que esperan (canal desconectado, whitelist) siguen 'queued' y, si
// fueran las más viejas, taparían para siempre a las que sí se pueden enviar.
const FETCH_LIMIT = 500;
const PEDIDO_WEB_KINDS = new Set(["pedido_por_vencer", "pedido_en_gracia"]);

interface OutboxRow {
  id: string;
  // NULL en los avisos de Mercado Libre (meli_*, 394) y en los reactivacion_* (429): no son de un pedido.
  order_id: string | null;
  kind: string;
  channel_owner: string;
  to_phone_e164: string;
  template_name: string;
  template_params: unknown;
  preview_text: string | null;
}

/** Variable posicional ("texto") o con nombre ({ name, text }), según cómo se creó la plantilla. */
function toTemplateParameter(param: unknown): Record<string, string> {
  if (param && typeof param === "object" && "name" in param && "text" in param) {
    return { type: "text", parameter_name: String(param.name), text: String(param.text) };
  }
  return { type: "text", text: String(param) };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const expectedSecret = Deno.env.get("WA_DISPATCH_CRON_SECRET") || "";
  const receivedSecret = req.headers.get("x-cron-secret") || "";
  if (!expectedSecret || receivedSecret !== expectedSecret) {
    console.warn("wa-dispatch: secreto inválido o no configurado");
    return new Response("Unauthorized", { status: 401 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") || "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "",
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  const ycloudApiKey = Deno.env.get("YCLOUD_API_KEY") || "";
  if (!ycloudApiKey) {
    console.log("wa-dispatch: YCLOUD_API_KEY no configurada todavía, nada para hacer");
    return new Response(JSON.stringify({ ok: true, note: "ycloud_api_key_not_set", processed: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  const { data: rows, error: fetchError } = await supabase
    .from("wa_outbox")
    .select("id, order_id, kind, channel_owner, to_phone_e164, template_name, template_params, preview_text")
    .eq("status", "queued")
    .order("created_at", { ascending: true })
    .limit(FETCH_LIMIT);

  if (fetchError) {
    console.error("wa-dispatch: error leyendo wa_outbox", fetchError);
    return new Response(JSON.stringify({ ok: false, error: fetchError.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { data: channels, error: channelsError } = await supabase
    .from("wa_channels")
    .select("owner_key, phone_e164, status");

  if (channelsError) {
    console.error("wa-dispatch: error leyendo wa_channels", channelsError);
    return new Response(JSON.stringify({ ok: false, error: channelsError.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const channelByOwner = new Map((channels || []).map((c) => [c.owner_key, c]));

  // Avisos de Mercado Libre (394): se revalida el interruptor global y la whitelist al despachar, porque la
  // fila pudo encolarse antes de que se apagara el modo. Las filas quedan 'queued' (no se pierden).
  const { data: waSettings } = await supabase
    .from("wa_settings")
    .select("mode, whitelist_phones")
    .eq("id", true)
    .maybeSingle();
  const digits = (p: string) => String(p || "").replace(/\D/g, "");
  const meliAllowed = (to: string): boolean => {
    if (!waSettings || waSettings.mode === "off") return false;
    if (waSettings.mode === "whitelist") {
      return (waSettings.whitelist_phones || []).some((x: string) => digits(x) === digits(to));
    }
    return true;
  };

  let attempted = 0;
  let sent = 0;
  let failed = 0;
  let skippedNoChannel = 0;
  let skippedRevision = 0;

  for (const row of (rows || []) as OutboxRow[]) {
    if (attempted >= BATCH_LIMIT) break;
    const isMeliAlert = row.kind.startsWith("meli_");
    if (isMeliAlert && !meliAllowed(row.to_phone_e164)) {
      skippedNoChannel++;
      continue;
    }

    // Promociones (429): entre que se encoló y ahora pudo pedir la baja, escribir o comprar. Si ya no corresponde
    // se descarta y se libera dedupe_key, así mañana se vuelve a evaluar. Si la revisión falla, no se envía.
    // Avisos de pedido web (439): lo mismo, por si ya lo cerró o lo prorrogó.
    const revisor = row.kind.startsWith("reactivacion_")
      ? "fn_wa_reactivacion_revisar"
      : PEDIDO_WEB_KINDS.has(row.kind)
        ? "fn_wa_pedidos_web_revisar"
        : null;
    if (revisor) {
      const { data: motivo, error: revisarError } = await supabase.rpc(revisor, {
        p_outbox_id: row.id,
      });
      if (revisarError) {
        console.error(`wa-dispatch: no se pudo revisar ${row.id}`, revisarError);
        continue;
      }
      if (motivo) {
        await supabase
          .from("wa_outbox")
          .update({ status: "skipped", skip_reason: motivo, dedupe_key: null, updated_at: new Date().toISOString() })
          .eq("id", row.id)
          .eq("status", "queued");
        skippedRevision++;
        continue;
      }
    }

    const channel = channelByOwner.get(row.channel_owner);
    if (!channel || channel.status !== "connected" || !channel.phone_e164) {
      // Canal todavía no conectado. No se toca la fila: queda 'queued' y se reintenta sola.
      skippedNoChannel++;
      continue;
    }

    // Reclamo atómico (397): dos invocaciones simultáneas (p. ej. dos crons a la misma hora) leen la misma fila
    // 'queued'; solo la que logra pasarla a 'sending' la envía. Evita el doble envío.
    const { data: claimed } = await supabase
      .from("wa_outbox")
      .update({ status: "sending", updated_at: new Date().toISOString() })
      .eq("id", row.id)
      .eq("status", "queued")
      .select("id");
    if (!claimed || claimed.length === 0) {
      continue;
    }
    attempted++;

    const params = Array.isArray(row.template_params) ? row.template_params : [];

    let res: Response;
    try {
      res = await fetch(YCLOUD_MESSAGES_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": ycloudApiKey },
        body: JSON.stringify({
          from: channel.phone_e164,
          to: row.to_phone_e164,
          externalId: row.id,
          ...(row.kind === "reactivacion_respuesta"
            ? { type: "text", text: { body: row.preview_text } }
            : {
                type: "template",
                filterUnsubscribed: true,
                template: {
                  name: row.template_name,
                  language: { code: "es_AR" },
                  // Las plantillas sin variables omiten 'components' (un body con parameters:[] puede ser rechazado).
                  ...(params.length > 0
                    ? {
                        components: [
                          {
                            type: "body",
                            parameters: params.map(toTemplateParameter),
                          },
                        ],
                      }
                    : {}),
                },
              }),
        }),
      });
    } catch (err) {
      console.error(`wa-dispatch: fetch falló para ${row.id}`, err);
      await supabase
        .from("wa_outbox")
        .update({
          status: "failed",
          error_code: "network_error",
          error_message: err instanceof Error ? err.message : String(err),
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      failed++;
      continue;
    }

    const out = await res.json().catch(() => ({}));

    if (res.ok) {
      await supabase
        .from("wa_outbox")
        .update({
          status: "sent",
          ycloud_message_id: out?.id ?? null,
          sent_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id);

      // Refleja el envío automático en la misma tabla que ya usa el Kanban para el aviso manual
      // (evita que Ani/Fati reenvíen a mano por duplicado). Solo si la fila es de un pedido.
      if (row.order_id) {
        await supabase
          .from("admin_order_expiry_warn_sent")
          .upsert(
            { order_id: row.order_id, sent_at: new Date().toISOString(), sent_by: null },
            { onConflict: "order_id" },
          );
      }

      sent++;
    } else {
      await supabase
        .from("wa_outbox")
        .update({
          status: "failed",
          error_code: out?.error?.code ?? String(res.status),
          error_message: out?.error?.message ?? null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id);
      failed++;
      console.error(`wa-dispatch: YCloud rechazó ${row.id}`, res.status, out);
    }
  }

  const summary = { ok: true, processed: (rows || []).length, sent, failed, skippedNoChannel, skippedRevision };
  console.log("wa-dispatch:", JSON.stringify(summary));
  return new Response(JSON.stringify(summary), { headers: { "Content-Type": "application/json" } });
});
