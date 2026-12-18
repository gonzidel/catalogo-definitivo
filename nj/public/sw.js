/**
 * FYL kill-switch Service Worker.
 * Reemplaza el SW legacy de Firebase/catalogo1 en el mismo /sw.js.
 * Limpia Cache Storage, se desregistra y recarga clientes controlados.
 * No intercepta fetch (todo va a red).
 */
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const names = await caches.keys();
        await Promise.all(names.map((name) => caches.delete(name).catch(() => undefined)));
      } catch (_) {
        /* best-effort */
      }
      try {
        await self.registration.unregister();
      } catch (_) {
        /* best-effort */
      }
      try {
        const windows = await self.clients.matchAll({ type: "window" });
        for (const client of windows) {
          if (typeof client.navigate === "function" && client.url) {
            try {
              client.navigate(client.url);
            } catch (_) {
              /* best-effort */
            }
          }
        }
      } catch (_) {
        /* best-effort */
      }
    })()
  );
});
