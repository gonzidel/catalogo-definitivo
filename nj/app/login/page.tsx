import { Suspense } from "react";
import type { Metadata } from "next";
import { EMAIL_CODE_LOGIN_ENABLED } from "@/lib/auth/login-flow";
import LoginClient from "./LoginClient";

export const metadata: Metadata = {
  title: "Acceso clientes — FYL Catálogo",
  description: "Ingresá a tu cuenta para ver tus pedidos y acceder al catálogo mayorista.",
};

export default function LoginPage() {
  return (
    // data-email-code: marcador de test/smoke-prod-nj-markers.mjs
    <div data-email-code={EMAIL_CODE_LOGIN_ENABLED ? "1" : "0"}>
      <Suspense fallback={null}>
        <LoginClient />
      </Suspense>
    </div>
  );
}
