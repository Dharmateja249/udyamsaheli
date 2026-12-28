self.addEventListener("push", (event) => {
  const { title, body, orderId } = event.data.json();
  if (!/^[a-zA-Z0-9_-]+$/.test(orderId)) return;
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag: "order-" + orderId,
    data: { orderId },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { orderId } = event.notification.data;
  const url = new URL("/seller/orders/" + encodeURIComponent(orderId), self.location.origin);
  event.waitUntil(self.clients.openWindow(url.href));
});
