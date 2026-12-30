"use client";

import { useEffect, useMemo, useState } from "react";
import { orderBelongsOnKanban, type BoardScope } from "@/lib/orders/board-scope";
import { buildExpiryBellNotifications } from "@/lib/orders/expiry-bell-notifications";
import {
  isCustomerClosedNotificationKind,
  messageBellAllowsOrderSource,
} from "@/lib/orders/closed-order-messages";
import {
  useExpiryWarnSentStore,
  getExpiryWarnCooldownActiveIdsFromMap,
} from "@/lib/orders/expiry-warning-sent";
import { buildWhatsAppUrl } from "@/lib/orders/domain";
import { orderMatchesKanbanInboxView } from "@/lib/orders/kanban-inbox";
import {
  useOrderMsgNotifsStore,
  type OrderMsgNotification,
} from "@/lib/orders/local-wait-notifications";
import { useOrdersStore } from "@/hooks/useOrders";
import { loadBellSentIds, persistBellSentId } from "@/lib/orders/bell-sent";
import ClosedNoticeActions from "@/components/orders/ClosedNoticeActions";
import { recordInformedNotice, saveSentNoticeText } from "@/lib/orders/informed-total";
import { useOrderAmountsStore } from "@/lib/orders/order-amounts-store";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function NotifCard({
  notif,
  onCopy,
  onSend,
  onDismiss,
  onSendClosed,
  onCopiedClosed,
  orderVersion,
  sent,
}: {
  notif: OrderMsgNotification;
  onCopy: () => void;
  onSend: () => void;
  onDismiss: () => void;
  onSendClosed: (text: string) => Promise<void>;
  onCopiedClosed: (text: string) => Promise<void>;
  orderVersion: string;
  sent: boolean;
}) {
  const waEmpty = buildWhatsAppUrl(notif.phone);
  const isExpiry = notif.kind === "expiry_warning";
  const isClosed = isCustomerClosedNotificationKind(notif.kind);
  const copied = Boolean(notif.copiedAt);

  let cardClass = "order-msg-bell__card";
  if (sent) {
    cardClass += " order-msg-bell__card--sent";
  } else if (isExpiry) {
    cardClass += " order-msg-bell__card--expiry";
  } else if (isClosed) {
    cardClass += " order-msg-bell__card--closed";
  } else if (copied) {
    cardClass += " order-msg-bell__card--copied";
  }

  return (
    <article className={cardClass}>
      <button
        type="button"
        className="order-msg-bell__card-close"
        aria-label="Cerrar aviso"
        onClick={onDismiss}
      >
        ×
      </button>
      {isClosed ? <span className="order-msg-bell__card-badge">Cerrado</span> : null}
      <p className="order-msg-bell__card-name">{notif.customerName}</p>
      {notif.phone && waEmpty ? (
        <a
          className="order-msg-bell__card-phone"
          href={waEmpty}
          target="_blank"
          rel="noopener noreferrer"
        >
          {notif.phone}
        </a>
      ) : (
        <span className="order-msg-bell__card-phone order-msg-bell__card-phone--muted">
          Sin teléfono
        </span>
      )}
      {isClosed ? (
        <ClosedNoticeActions
          notif={notif}
          orderVersion={orderVersion}
          sent={sent}
          copyText={copyText}
          onSend={onSendClosed}
          onCopied={onCopiedClosed}
        />
      ) : (
        <div className="order-msg-bell__card-actions">
          <button type="button" className="order-msg-bell__btn" onClick={onCopy}>
            Copiar mensaje
          </button>
          <button
            type="button"
            className="order-msg-bell__btn order-msg-bell__btn--primary"
            disabled={!notif.phone}
            title={sent ? "Ya enviado — se puede reenviar" : "Enviar por WhatsApp"}
            onClick={onSend}
          >
            Enviar mensaje
          </button>
        </div>
      )}
    </article>
  );
}

interface OrderMessageBellProps {
  boardScope: BoardScope;
}

/** Campana: avisos de espera resuelta, vencimiento y cierre clienta. */
export default function OrderMessageBell({ boardScope }: OrderMessageBellProps) {
  const [open, setOpen] = useState(false);
  const [dismissedExpiryIds, setDismissedExpiryIds] = useState<Set<string>>(new Set());
  const [sentIds, setSentIds] = useState<Set<string>>(() => loadBellSentIds());

  const hydrate = useOrderMsgNotifsStore((s) => s.hydrate);
  const subscribeRealtime = useOrderMsgNotifsStore((s) => s.subscribeRealtime);
  const notifications = useOrderMsgNotifsStore((s) => s.notifications);
  const markCopied = useOrderMsgNotifsStore((s) => s.markCopied);
  const dismiss = useOrderMsgNotifsStore((s) => s.dismiss);
  const completeClosed = useOrderMsgNotifsStore((s) => s.completeClosed);
  const invalidateAmounts = useOrderAmountsStore((s) => s.invalidate);

  const hydrateExpirySent = useExpiryWarnSentStore((s) => s.hydrate);
  const markExpirySent = useExpiryWarnSentStore((s) => s.markSent);
  const expirySentAtByOrderId = useExpiryWarnSentStore((s) => s.sentAtByOrderId);

  const orders = useOrdersStore((s) => s.orders);
  const warehouseIds = useOrdersStore((s) => s.warehouseIds);
  const inboxView = useOrdersStore((s) => s.inboxView);

  const ordersById = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);

  const notificationBelongsToBoard = useMemo(() => {
    return (notif: OrderMsgNotification): boolean => {
      if (!notif.orderId) return boardScope === "shipping";
      const order = ordersById.get(notif.orderId);
      if (!order) {
        // Sin pedido en memoria: en retiro no mostrar (evita avisos de pedidos admin).
        // En shipping mantener avisos mientras recarga.
        return boardScope === "shipping";
      }
      if (!messageBellAllowsOrderSource(notif.kind, order)) return false;
      if (!orderBelongsOnKanban(order, boardScope, warehouseIds)) return false;
      // Inbox Ani/Fati: misma regla que Activos (General = todas).
      if (boardScope === "shipping" && inboxView !== "general") {
        return orderMatchesKanbanInboxView(order, inboxView, { boardScope });
      }
      return true;
    };
  }, [boardScope, ordersById, warehouseIds, inboxView]);

  useEffect(() => {
    void hydrate();
    void hydrateExpirySent();
    const unsub = subscribeRealtime();
    return unsub;
  }, [hydrate, hydrateExpirySent, subscribeRealtime]);

  const dbNotifications = useMemo(
    () =>
      notifications.filter(
        (n) => n.kind !== "local_cannot_separate" && notificationBelongsToBoard(n)
      ),
    [notifications, notificationBelongsToBoard]
  );

  const expiryNotifications = useMemo(
    () =>
      buildExpiryBellNotifications(
        orders,
        getExpiryWarnCooldownActiveIdsFromMap(expirySentAtByOrderId),
        dismissedExpiryIds
      ).filter(notificationBelongsToBoard),
    [orders, expirySentAtByOrderId, dismissedExpiryIds, notificationBelongsToBoard]
  );

  const messageNotifications = useMemo(() => {
    return [...expiryNotifications, ...dbNotifications].sort((a, b) => {
      if (a.kind === "expiry_warning" && b.kind !== "expiry_warning") return -1;
      if (b.kind === "expiry_warning" && a.kind !== "expiry_warning") return 1;
      const aClosed = isCustomerClosedNotificationKind(a.kind);
      const bClosed = isCustomerClosedNotificationKind(b.kind);
      if (aClosed && !bClosed) return -1;
      if (bClosed && !aClosed) return 1;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [expiryNotifications, dbNotifications]);

  const count = messageNotifications.length;
  const hasPendingCopy = messageNotifications.some(
    (n) => n.kind === "expiry_warning" || !n.copiedAt
  );

  const markCardSent = (id: string) => {
    setSentIds(persistBellSentId(id));
  };

  const handleCopy = async (notif: OrderMsgNotification) => {
    const ok = await copyText(notif.message);
    if (!ok) return;
    if (notif.kind === "expiry_warning") return;
    await markCopied(notif.id);
  };

  const handleSend = async (notif: OrderMsgNotification) => {
    const ok = await copyText(notif.message);
    if (!ok) return;

    if (notif.kind === "expiry_warning") {
      if (notif.orderId) {
        await markExpirySent(notif.orderId);
      }
      const url = buildWhatsAppUrl(notif.phone, notif.message);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      markCardSent(notif.id);
      return;
    }

    await markCopied(notif.id);
    const url = buildWhatsAppUrl(notif.phone, notif.message);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    markCardSent(notif.id);
  };

  const noticeTarget = (notif: OrderMsgNotification) =>
    notif.orderId
      ? {
          orderId: notif.orderId,
          kind: notif.kind,
          customerName: notif.customerName,
          phone: notif.phone,
        }
      : null;

  const handleCopiedClosed = async (notif: OrderMsgNotification, text: string) => {
    const target = noticeTarget(notif);
    if (!target) return;
    await recordInformedNotice(getSupabaseBrowserClient(), target, text);
    invalidateAmounts(target.orderId);
  };

  const handleSendClosed = async (notif: OrderMsgNotification, text: string) => {
    const url = buildWhatsAppUrl(notif.phone, text);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    const target = noticeTarget(notif);
    if (target) {
      await saveSentNoticeText(getSupabaseBrowserClient(), notif.id, target, text);
    }
    await completeClosed(notif.id, true);
    if (target) invalidateAmounts(target.orderId);
    markCardSent(notif.id);
  };

  const handleDismiss = (notif: OrderMsgNotification) => {
    if (notif.kind === "expiry_warning") {
      if (notif.orderId) {
        setDismissedExpiryIds((prev) => {
          const next = new Set(prev);
          next.add(notif.orderId!);
          return next;
        });
      }
      return;
    }
    void dismiss(notif.id);
  };

  const badgeLabel = count > 99 ? "99+" : String(count);

  return (
    <div className="order-msg-bell">
      <button
        type="button"
        className={`order-msg-bell__trigger${count > 0 && hasPendingCopy ? " order-msg-bell__trigger--pulse" : ""}`}
        aria-label={
          count > 0 ? `Notificaciones de mensajes: ${count}` : "Notificaciones de mensajes"
        }
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="order-msg-bell__icon" aria-hidden>
          🔔
        </span>
        {count > 0 ? (
          <span className="order-msg-bell__badge" aria-hidden>
            {badgeLabel}
          </span>
        ) : null}
      </button>

      {open ? (
        <>
          <div
            className="order-msg-bell__backdrop"
            role="presentation"
            onClick={() => setOpen(false)}
          />
          <div className="order-msg-bell__panel" role="dialog" aria-label="Mensajes pendientes">
            <div className="order-msg-bell__panel-head">
              <h2 className="order-msg-bell__panel-title">Mensajes</h2>
              <button
                type="button"
                className="order-msg-bell__panel-close"
                aria-label="Cerrar panel"
                onClick={() => setOpen(false)}
              >
                ×
              </button>
            </div>
            {count === 0 ? (
              <p className="order-msg-bell__empty">Sin avisos pendientes</p>
            ) : (
              <div className="order-msg-bell__list">
                {messageNotifications.map((notif) => {
                  const order = notif.orderId ? ordersById.get(notif.orderId) : undefined;
                  return (
                    <NotifCard
                      key={notif.id}
                      notif={notif}
                      orderVersion={`${order?.status}|${order?.total_amount}|${order?.notes}`}
                      sent={sentIds.has(notif.id)}
                      onCopy={() => void handleCopy(notif)}
                      onSend={() => void handleSend(notif)}
                      onSendClosed={(text) => handleSendClosed(notif, text)}
                      onCopiedClosed={(text) => handleCopiedClosed(notif, text)}
                      onDismiss={() => handleDismiss(notif)}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
