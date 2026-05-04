self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload;
  try { payload = event.data.json(); } catch { payload = { title: "Smart Money Signal", body: event.data.text() }; }
  event.waitUntil(
    self.registration.showNotification(payload.title || "Smart Money Signal", {
      body: payload.body || "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: payload.tag || "sms-signal",
      data: { url: payload.url || "/" },
      vibrate: [200, 100, 200]
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/";
  event.waitUntil(clients.matchAll({ type: "window" }).then((cs) => {
    const found = cs.find((c) => c.url === url && "focus" in c);
    if (found) return found.focus();
    return clients.openWindow(url);
  }));
});
