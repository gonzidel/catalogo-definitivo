import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import HowtoTabs from "@/components/howto/HowtoTabs";
import FaqSection from "@/components/howto/FaqSection";
import JsonLdScript from "@/lib/seo/JsonLdScript";
import { faqJsonLd } from "@/lib/seo/json-ld";
import { CATALOG_FAQ_ITEMS, FULL_FAQ_ITEMS } from "@/lib/constants/faq";
import { getPublicMinCopy } from "@/lib/config/temp-order-min";
import { EXP_CATALOG_ONLY, EXP_FULL_ONLY } from "@/lib/rollout/client";
import { buildGeneralWhatsappUrl } from "@/lib/utils/whatsapp";

// Metadata y FAQ JSON-LD de catalog: es la variante que ven los crawlers (sin cookie full).
export const metadata: Metadata = {
  title: "Cómo usar el catálogo | FYL Moda",
  description:
    "Explorá productos, revisá stock, descargá fotos y consultanos por WhatsApp para coordinar tu pedido.",
  alternates: { canonical: "/como-comprar" },
};

function CatalogHowto() {
  return (
    <div className={EXP_CATALOG_ONLY} style={{ display: "contents" }}>
      <section className="howto-hero" aria-labelledby="howto-title-catalog">
        <Suspense>
          <HowtoTabs />
        </Suspense>
        <h2 id="howto-title-catalog">Cómo usar el catálogo</h2>
        <p className="howto-hero__lead">
          Explorá productos, revisá stock, descargá fotos y consultanos por
          WhatsApp para coordinar tu pedido.
        </p>
      </section>

      <section className="howto-section" aria-labelledby="howto-steps-title-catalog">
        <div className="howto-section__head">
          <h2 id="howto-steps-title-catalog">Cómo hacer tu pedido</h2>
        </div>
        <ol className="steps" aria-label="Pasos para comprar">
          <li className="step">
            <div className="step__num">1</div>
            <div className="step__body">
              <h3>Elegí los modelos que querés vender</h3>
              <p>Explorá el catálogo y revisá fotos, talles y stock disponible</p>
            </div>
          </li>
          <li className="step">
            <div className="step__num">2</div>
            <div className="step__body">
              <h3>Prepará tus ventas con las fotos</h3>
              <p>Podés descargar o compartir imágenes con tus clientas</p>
            </div>
          </li>
          <li className="step">
            <div className="step__num">3</div>
            <div className="step__body">
              <h3>Consultanos por WhatsApp</h3>
              <p>Te ayudamos a armar y confirmar tu pedido</p>
            </div>
          </li>
        </ol>
        <div className="howto-hero__actions">
          <Link href="/" className="btn btn-primary btn-wide">
            Volver al catálogo
          </Link>
        </div>
      </section>

      <section className="howto-section" aria-labelledby="howto-notes-title-catalog">
        <div className="howto-section__head">
          <h2 id="howto-notes-title-catalog">Antes de hacer tu pedido</h2>
          <p className="muted">Datos importantes para comprar</p>
        </div>
        <div className="cards">
          <article className="info-card">
            <h3>Stock disponible</h3>
            <p>Podés ver qué hay disponible antes de consultar</p>
          </article>
          <article className="info-card">
            <h3>Envíos a todo el país</h3>
            <p>
              Hacemos envíos a todo el país. También podés retirar en
              Resistencia con coordinación previa
            </p>
            <p>Resistencia, Chaco.</p>
          </article>
          <article className="info-card">
            <h3>Pagos simples</h3>
            <p>Transferencia o contra reembolso según tu localidad</p>
          </article>
        </div>
      </section>

      <FaqSection items={CATALOG_FAQ_ITEMS} id="howto-faq-catalog" />

      <section className="howto-final" aria-label="Acción final">
        <h2>¿Querés consultar un modelo?</h2>
        <p className="muted">
          Entrá al catálogo, elegí el producto y escribinos por WhatsApp.
        </p>
        <Link href="/" className="btn btn-primary btn-wide">
          Ver catálogo
        </Link>
      </section>
    </div>
  );
}

function FullHowto() {
  const copy = getPublicMinCopy();

  return (
    <div className={EXP_FULL_ONLY} style={{ display: "contents" }}>
      <section className="howto-hero" aria-labelledby="howto-title">
        <Suspense>
          <HowtoTabs />
        </Suspense>
        <h2 id="howto-title">{copy.howtoTitle}</h2>
        <p className="howto-hero__lead">{copy.howtoLead}</p>
        <div className="howto-hero__actions">
          <Link href="/" className="btn btn-primary btn-wide">
            Elegir productos
          </Link>
        </div>
        <div className="howto-hero__chips">
          <span className="chip">No pagás en la web</span>
          <span className="chip">7 días para sumar</span>
          <span className="chip">Envíos a todo el país</span>
        </div>
      </section>

      <section
        className="howto-section"
        id="howto-steps"
        aria-labelledby="howto-steps-title"
      >
        <div className="howto-section__head">
          <h2 id="howto-steps-title">Tu compra en 4 pasos</h2>
        </div>
        <ol className="steps" aria-label="Pasos para comprar">
          <li className="step">
            <div className="step__num">1</div>
            <div className="step__body">
              <h3>Elegí tus productos</h3>
              <p>Sumá al carrito los modelos, talles y colores que quieras.</p>
            </div>
          </li>
          <li className="step">
            <div className="step__num">2</div>
            <div className="step__body">
              <h3>Tocá &quot;Hacer pedido&quot;</h3>
              <p>
                Ingresás con Google o con tu email y el carrito pasa a Mi
                pedido. Todavía no se paga ni se envía.
              </p>
            </div>
          </li>
          <li className="step">
            <div className="step__num">3</div>
            <div className="step__body">
              <h3>Sumá más durante 7 días</h3>
              <p>{copy.howtoStep3}</p>
            </div>
          </li>
          <li className="step">
            <div className="step__num">4</div>
            <div className="step__body">
              <h3>Coordinamos pago y entrega</h3>
              <p>
                Cuando cerrás el pedido lo preparamos y te escribimos por
                WhatsApp para coordinar el pago y el envío o retiro.
              </p>
            </div>
          </li>
        </ol>
      </section>

      <section
        className="howto-section"
        id="howto-notes"
        aria-labelledby="howto-notes-title"
      >
        <div className="howto-section__head">
          <h2 id="howto-notes-title">Pago, envío y stock</h2>
        </div>
        <div className="cards">
          <article className="info-card">
            <h3>Medios de pago</h3>
            <p>
              Transferencia o contra reembolso según localidad. Si pagás con
              tarjeta puede haber un recargo; te lo indicamos por WhatsApp.
            </p>
          </article>
          <article className="info-card">
            <h3>Envíos y retiro</h3>
            <p>
              Hacemos envíos a todo el país. También podés retirar en el local,
              Av. Alberdi 1099, Resistencia, Chaco. Coordiná con nosotros antes
              de venir.
            </p>
          </article>
          <article className="info-card">
            <h3>Stock</h3>
            <p>
              Si algún producto no tiene stock, te avisamos para que puedas
              cambiarlo o quitarlo.
            </p>
          </article>
        </div>
      </section>

      <FaqSection items={FULL_FAQ_ITEMS} />

      <section className="howto-final" aria-label="Acción final">
        <h2>¿Lista para armar tu pedido?</h2>
        <p className="muted">{copy.howtoFinalCta}</p>
        <Link href="/" className="btn btn-primary btn-wide">
          Elegir productos
        </Link>
        <a
          href={buildGeneralWhatsappUrl()}
          className="btn btn-wide"
          target="_blank"
          rel="noopener noreferrer"
        >
          Tengo una duda, escribir por WhatsApp
        </a>
      </section>
    </div>
  );
}

export default function ComoComprarPage() {
  return (
    <main className="howto" aria-label="Cómo comprar por mayor">
      <JsonLdScript
        data={faqJsonLd(CATALOG_FAQ_ITEMS.map((item) => ({ question: item.q, answer: item.a })))}
      />
      <CatalogHowto />
      <FullHowto />

      <section className="howto-section" aria-label="Redes sociales">
        <div className="howto-section__head">
          <h2>Nuestras redes</h2>
          <p className="muted">
            Podés ver nuestros productos y cómo trabajamos en nuestras redes.
          </p>
        </div>
        <div className="about-fyl__socialActions" aria-label="Acciones de redes">
          <a
            className="btn about-fyl__socialBtn about-fyl__socialBtn--ig"
            href="https://www.instagram.com/fylmodaok/"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Abrir Instagram @fylmodaok"
          >
            <span className="about-fyl__socialIcon">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/assets/icons/instagram.svg" alt="Instagram" />
            </span>
            <span className="about-fyl__socialText">
              <span className="about-fyl__socialLabel">Instagram</span>
              <span className="about-fyl__socialHandle">@fylmodaok</span>
            </span>
            <span className="about-fyl__socialGo" aria-hidden="true">↗</span>
          </a>
          <a
            className="btn about-fyl__socialBtn about-fyl__socialBtn--fb"
            href="https://www.facebook.com/FyLcalzados1"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Abrir Facebook FyL Calzados"
          >
            <span className="about-fyl__socialIcon">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/assets/icons/facebook.svg" alt="Facebook" />
            </span>
            <span className="about-fyl__socialText">
              <span className="about-fyl__socialLabel">Facebook</span>
              <span className="about-fyl__socialHandle">FyL Calzados</span>
            </span>
            <span className="about-fyl__socialGo" aria-hidden="true">↗</span>
          </a>
        </div>
      </section>
    </main>
  );
}
