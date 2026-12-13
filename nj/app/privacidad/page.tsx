import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Política de privacidad | FYL Moda",
  description:
    "Qué datos recopila FyL Moda, para qué los usa y cómo pedir que eliminemos tu cuenta.",
  alternates: { canonical: "/privacidad" },
};

const EMAIL = "soporte@fylmoda.com.ar";

/** Política de privacidad del sitio y de la app Android (URL declarada en Google Play). */
export default function PrivacidadPage() {
  const mail = <a href={`mailto:${EMAIL}`}>{EMAIL}</a>;

  return (
    <main className="howto" aria-label="Política de privacidad">
      <section className="howto-section">
        <article className="info-card">
          <div className="about-fyl__eyebrow">FYL Moda</div>
          <h1>Política de privacidad</h1>
          <p className="muted">Actualizada: 12 de diciembre de 2026.</p>
          <p>
            FyL Moda (Av. Alberdi 1099, Resistencia, Chaco, Argentina) es
            responsable de los datos que se tratan en www.fylmoda.com.ar y en
            la app FyL Moda para Android.
          </p>

          <h2>Qué datos recopilamos</h2>
          <ul>
            <li>
              Si ingresás con Google: nombre, email e identificador de tu
              cuenta.
            </li>
            <li>
              Si completás tu perfil o hacés un pedido: nombre y apellido,
              teléfono, DNI, dirección, localidad y provincia.
            </li>
            <li>Tus pedidos y los productos reservados.</li>
            <li>
              Cómo usás el catálogo: páginas vistas, búsquedas, toques y datos
              del dispositivo.
            </li>
          </ul>

          <h2>Para qué los usamos</h2>
          <ul>
            <li>Darte acceso a tu cuenta.</li>
            <li>Gestionar pedidos, reservas y envíos.</li>
            <li>Atenderte y avisarte sobre tu pedido y novedades comerciales.</li>
            <li>Mejorar el catálogo.</li>
            <li>Medir nuestra publicidad y mostrarte anuncios de FyL Moda.</li>
          </ul>

          <h2>Con quién los compartimos</h2>
          <p>
            No vendemos tus datos. Los tratan los servicios que hacen funcionar
            el sitio (Supabase y Vercel), el ingreso y la analítica (Google), el
            análisis de uso (Microsoft Clarity), la mensajería (WhatsApp) y, para
            los envíos, la empresa de transporte. También los entregamos si una
            obligación legal lo exige.
          </p>
          <p>
            Usamos el Pixel de Meta: comparte con Meta (Facebook e Instagram)
            las páginas que visitás, los toques en los banners y datos del
            navegador y del dispositivo, para medir la publicidad y mostrarte
            anuncios. Meta los trata según su propia política; podés limitar
            los anuncios personalizados desde tu cuenta de Facebook o Instagram.
          </p>

          <h2>Cookies</h2>
          <p>
            Usamos cookies y tecnologías similares para mantener tu sesión,
            recordar preferencias, medir el uso y medir la publicidad.
          </p>

          <h2>Cuánto tiempo los guardamos</h2>
          <p>
            El necesario para operar, dar soporte y cumplir obligaciones legales.
          </p>

          <h2>Seguridad</h2>
          <p>
            La información viaja cifrada y aplicamos medidas razonables para
            protegerla. Ningún sistema es completamente infalible.
          </p>

          <h2>Tus derechos</h2>
          <p>Podés pedir ver, corregir o eliminar tus datos.</p>

          <h2 id="eliminar-cuenta">Eliminar tu cuenta</h2>
          <p>
            Escribinos a {mail} desde el email de tu cuenta y pedí “eliminar mi
            cuenta”. Borramos tu cuenta y tus datos personales, salvo los
            registros que la ley nos obligue a conservar (por ejemplo,
            comprobantes de venta). Te confirmamos cuando esté hecho.
          </p>

          <h2>Contacto</h2>
          <p>FyL Moda · {mail}</p>
        </article>
      </section>

      <section className="howto-final" aria-label="Volver">
        <Link href="/" className="btn btn-ghost btn-wide">
          Volver al catálogo
        </Link>
      </section>
    </main>
  );
}
