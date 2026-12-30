-- Rollback 439. Para frenar los avisos alcanza con:
--   UPDATE public.wa_pedidos_web_settings SET modo = 'off' WHERE id;
-- Conserva el historial de wa_outbox, así que el CHECK sigue aceptando los dos tipos. wa-dispatch puede quedar
-- como está: sin filas de estos tipos no llama a la función borrada.
BEGIN;
SELECT cron.unschedule('wa-pedidos-web-enqueue');
UPDATE public.wa_outbox SET status = 'skipped', skip_reason = 'rollback_439', updated_at = now()
WHERE kind IN ('pedido_por_vencer', 'pedido_en_gracia') AND status = 'queued';
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.rpc_wa_ai_pending_turns(timestamptz,integer,integer)'::regprocedure);
  v_new text := replace(v_def, 'AND (w.kind LIKE ''reactivacion\_%'' OR (w.kind IN (''pedido_por_vencer'', ''pedido_en_gracia'') AND w.created_at >= li.received_at - interval ''2 days''))', 'AND w.kind LIKE ''reactivacion\_%''');
BEGIN
  IF v_new = v_def THEN
    RAISE EXCEPTION 'Rollback 439: rpc_wa_ai_pending_turns cambió. No se aplicó nada.';
  END IF;
  EXECUTE v_new;
END $$;
DROP FUNCTION public.rpc_wa_cron_enqueue_pedidos_web(timestamptz);
DROP FUNCTION public.fn_wa_pedidos_web_candidatas(timestamptz);
DROP FUNCTION public.fn_wa_pedidos_web_revisar(uuid, timestamptz);
DROP FUNCTION public.fn_wa_pedidos_web_texto(text, text, text, text);
DROP TABLE public.wa_pedidos_web_settings;
NOTIFY pgrst, 'reload schema';
COMMIT;
