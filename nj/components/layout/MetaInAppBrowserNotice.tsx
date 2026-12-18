"use client";

import { useEffect, useState } from "react";
import { isMetaInAppBrowser } from "@/lib/meta-iab";

const DISMISS_KEY = "fyl_iab_open_browser_dismissed";

/** Intenta salir del WebView de Meta; si falla, el texto indica el menú ⋯. */
function openInExternalBrowser() {
  const { host, pathname, search, hash, protocol } = window.location;
  const path = `${pathname}${search}${hash}`;
  const ua = navigator.userAgent || "";

  if (/Android/i.test(ua)) {
    window.location.href =
      `intent://${host}${path}#Intent;scheme=https;action=android.intent.action.VIEW;end`;
    return;
  }

  if (/iPhone|iPad|iPod/i.test(ua)) {
    window.location.href = `x-safari-${protocol}//${host}${path}`;
    return;
  }

  window.location.assign(`${protocol}//${host}${path}`);
}

/**
 * Aviso para clientas que entran por el navegador interno de Facebook/Instagram,
 * donde a veces queda cacheada una versión vieja del sitio.
 */
export default function MetaInAppBrowserNotice() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(DISMISS_KEY) === "1") return;
    } catch {
      /* private mode */
    }
    if (isMetaInAppBrowser(navigator.userAgent || "")) {
      setVisible(true);
    }
  }, []);

  if (!visible) return null;

  function dismiss() {
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
    setVisible(false);
  }

  return (
    <div
      className="meta-iab-notice"
      role="status"
      data-meta-iab-notice="1"
      aria-label="Abrir en el navegador"
    >
      <p className="meta-iab-notice__text">
        Si la web se ve vieja o rara, abrila en Safari o Chrome.
      </p>
      <div className="meta-iab-notice__actions">
        <button
          type="button"
          className="meta-iab-notice__cta"
          onClick={openInExternalBrowser}
        >
          Abrir en el navegador
        </button>
        <button
          type="button"
          className="meta-iab-notice__close"
          onClick={dismiss}
          aria-label="Cerrar aviso"
        >
          ×
        </button>
      </div>
      <p className="meta-iab-notice__hint">O tocá ⋯ y elegí Abrir en el navegador.</p>
    </div>
  );
}
