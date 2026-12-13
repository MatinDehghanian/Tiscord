self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Keep app assets and private API requests on the usual network and browser cache paths.
self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(() => new Response(
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tiscord</title><h1>Tiscord is offline</h1><p>Reconnect to your server and reload this page.</p><a href="">Reload</a>',
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
    )));
  }
});

self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let data;
    try { data = event.data?.json(); } catch { return; }
    if (!data || typeof data.title !== "string") return;
    const url = new URL(data.url, self.location.origin);
    if (url.origin !== self.location.origin || url.pathname !== "/" || !url.searchParams.has("notification")) return;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (windows.some((client) => client.visibilityState === "visible" && client.focused)) return;
    await self.registration.showNotification(data.title, {
      body: "Open Tiscord to view it.",
      icon: "/icon-192.png",
      badge: "/favicon-32x32.png",
      tag: data.tag,
      data: { url: url.href },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL(event.notification.data?.url ?? "/", self.location.origin);
    if (url.origin !== self.location.origin || url.pathname !== "/") return;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === url.origin);
    if (existing) {
      await existing.focus();
      existing.postMessage({ type: "notification-open", url: url.href });
    } else {
      await self.clients.openWindow(url.href);
    }
  })());
});
