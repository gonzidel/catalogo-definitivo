"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  canAutoOpenLaunchOnboarding,
  incrementLaunchOnboardingViews,
  markLaunchOnboardingDismissed,
} from "@/lib/guide/launch-onboarding";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * El recorrido fue de lanzamiento y tapaba el inicio en la primera visita.
 * Ya no se abre solo; sigue disponible con ?novedades=1.
 */
const AUTO_OPEN_ENABLED = false;

const SLIDES = [
  {
    title: "Ahora podés hacer tu pedido cuando quieras",
    text: "Ya no necesitás esperar una respuesta por WhatsApp. Elegí tus productos, colores y talles directamente desde nuestro catálogo, en cualquier momento.",
    image: "/history/launch-mobile-cart.webp?v=20260826",
  },
  {
    title: "Reservá y seguí agregando productos",
    text: "Al armar tu pedido, los productos disponibles se reservan para vos. Tu pedido queda abierto durante 7 días para que puedas seguir sumando productos cuando quieras.",
    image: "/history/launch-mobile-order.webp?v=20260826",
  },
  {
    title: "Cuando estés lista, cerrá tu pedido",
    text: "¿Terminaste de elegir? Cerrá tu pedido y nosotros nos encargamos de prepararlo. Después te contactamos para coordinar el pago, envío o retiro.",
    image: "/history/launch-mobile-coordinate.webp?v=20260826",
  },
] as const;

export default function HomeLaunchOnboarding() {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [neverShowAgain, setNeverShowAgain] = useState(false);
  const active = SLIDES[activeIndex] ?? SLIDES[0];
  const isFirst = activeIndex === 0;
  const isLast = activeIndex === SLIDES.length - 1;

  const shouldForceOpen = useMemo(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("novedades") === "1";
  }, []);

  useEffect(() => {
    setMounted(true);
    let cancelled = false;
    let timer: number | null = null;

    async function maybeOpen() {
      if (!shouldForceOpen) {
        if (!AUTO_OPEN_ENABLED) return;
        try {
          const supabase = getSupabaseBrowserClient();
          const { data } = await supabase.auth.getSession();
          if (cancelled) return;
          // Clienta registrada: ya usa el catálogo; el aviso no aporta.
          if (data.session?.user) {
            markLaunchOnboardingDismissed();
            return;
          }
          if (!canAutoOpenLaunchOnboarding()) return;
        } catch {
          // Sin storage/sesión: mostrar una vez en esta visita como máximo.
          if (!canAutoOpenLaunchOnboarding()) return;
        }
      }

      timer = window.setTimeout(() => {
        if (cancelled) return;
        setOpen(true);
        if (shouldForceOpen) return;
        incrementLaunchOnboardingViews();
      }, shouldForceOpen ? 0 : 1200);
    }

    void maybeOpen();
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [shouldForceOpen]);

  // Solo al abrir: diapositiva activa; como máximo la siguiente (no las 3 al montar).
  useEffect(() => {
    if (!open) return;
    const activeSlide = SLIDES[activeIndex];
    if (activeSlide) {
      const current = new window.Image();
      current.src = activeSlide.image;
    }
    const nextSlide = SLIDES[activeIndex + 1];
    if (nextSlide) {
      const upcoming = new window.Image();
      upcoming.src = nextSlide.image;
    }
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    document.body.classList.add("modal-open");

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") close();
      if (event.key === "ArrowRight") next();
      if (event.key === "ArrowLeft") prev();
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.classList.remove("modal-open");
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, activeIndex, neverShowAgain]);

  function markDismissedIfNeeded(force = false) {
    if (!force && !neverShowAgain) return;
    markLaunchOnboardingDismissed();
  }

  function close(options?: { permanent?: boolean }) {
    markDismissedIfNeeded(Boolean(options?.permanent));
    setOpen(false);
  }

  function next() {
    if (activeIndex >= SLIDES.length - 1) {
      // Terminó el recorrido: no hace falta volver a molestar.
      close({ permanent: true });
      return;
    }
    setActiveIndex((index) => Math.min(SLIDES.length - 1, index + 1));
  }

  function prev() {
    setActiveIndex((index) => Math.max(0, index - 1));
  }

  if (!mounted || !open) return null;

  return createPortal(
    <div className="home-launch-onboarding" role="presentation" onClick={() => close()}>
      <div
        className="home-launch-onboarding__sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="home-launch-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="home-launch-onboarding__top">
          <button
            type="button"
            className="home-launch-onboarding__back"
            onClick={isFirst ? () => close() : prev}
            aria-label={isFirst ? "Cerrar novedades" : "Volver al paso anterior"}
          >
            <span aria-hidden="true">‹</span>
          </button>

          <div className="home-launch-onboarding__bars" aria-hidden="true">
            {SLIDES.map((slide, index) => (
              <span
                key={slide.title}
                className={[
                  "home-launch-onboarding__bar",
                  index <= activeIndex ? "is-active" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              />
            ))}
          </div>

          <button type="button" className="home-launch-onboarding__skip" onClick={() => close()}>
            Saltar
          </button>
        </div>

        <div className="home-launch-onboarding__body">
          <div className="home-launch-onboarding__image-wrap" aria-hidden="true">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className="home-launch-onboarding__image"
              src={active.image}
              width={560}
              height={560}
              alt=""
              decoding="async"
            />
          </div>

          <div className="home-launch-onboarding__copy">
            <span className="home-launch-onboarding__eyebrow">Novedades de la web</span>
            <h2 id="home-launch-title" className="home-launch-onboarding__title">
              {active.title}
            </h2>
            <p className="home-launch-onboarding__text">{active.text}</p>
          </div>
        </div>

        <div className="home-launch-onboarding__footer">
          <div className="home-launch-onboarding__dots" aria-label="Pasos de novedades">
            {SLIDES.map((slide, index) => (
              <button
                key={slide.title}
                type="button"
                className={[
                  "home-launch-onboarding__dot",
                  index === activeIndex ? "is-active" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => setActiveIndex(index)}
                aria-label={`Ir al paso ${index + 1}`}
                aria-current={index === activeIndex ? "step" : undefined}
              />
            ))}
          </div>

          <label className="home-launch-onboarding__never">
            <input
              type="checkbox"
              checked={neverShowAgain}
              onChange={(event) => setNeverShowAgain(event.target.checked)}
            />
            <span>No volver a mostrar</span>
          </label>

          <button type="button" className="home-launch-onboarding__next" onClick={next}>
            {isLast ? "Empezar a comprar" : "Siguiente"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
