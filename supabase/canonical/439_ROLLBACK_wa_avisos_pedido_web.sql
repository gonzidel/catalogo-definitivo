-- Rollback 439. Para frenar los avisos alcanza con:
--   UPDATE public.wa_pedidos_web_settings SET modo = 'off' WHERE id;
-- El bot tiene que tolerar que fn_wa_aviso_pedido_vigente no exista antes de correr esto.
-- Conserva el historial de wa_outbox, así que el CHECK sigue aceptando los dos tipos. wa-dispatch puede quedar
-- como está: sin filas de estos tipos no llama a la función borrada.
BEGIN;
SELECT cron.unschedule('wa-pedidos-web-enqueue');
UPDATE public.wa_outbox SET status = 'skipped', skip_reason = 'rollback_439', updated_at = now()
WHERE kind IN ('pedido_por_vencer', 'pedido_en_gracia') AND status = 'queued';
DROP FUNCTION public.rpc_wa_cron_enqueue_pedidos_web(timestamptz);
DROP FUNCTION public.fn_wa_pedidos_web_candidatas(timestamptz);
DROP FUNCTION public.fn_wa_pedidos_web_revisar(uuid, timestamptz);
DROP FUNCTION public.fn_wa_pedidos_web_texto(text, text, text);
DROP FUNCTION public.fn_wa_aviso_pedido_vigente(text, timestamptz);
DROP TABLE public.wa_pedidos_web_settings;
NOTIFY pgrst, 'reload schema';
COMMIT;
