import type { MetadataRoute } from "next";

/**
 * Web App Manifest (PWA / TWA Android).
 * Next lo publica en /manifest.webmanifest y agrega el <link rel="manifest">.
 * La app Android es solo para clientas: start_url apunta al catálogo.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "FyL Moda",
    short_name: "FyL Moda",
    description:
      "Mayorista de calzado e indumentaria femenina. Catálogo con stock visible y pedidos por mayor.",
    lang: "es-AR",
    dir: "ltr",
    start_url: "/?utm_source=app_android",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#FFFFFF",
    theme_color: "#CD844D",
    categories: ["shopping", "business"],
    icons: [
      { src: "/app-icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/app-icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: "/app-icons/icon-maskable-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/app-icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
