// Solo para la página de prueba (scope /prueba-notificacion/). No cachea ni intercepta pedidos.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow("/prueba-notificacion/index.html"));
});
