self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Only the public shell of an approved client is needed to reopen during an
// outage. Never put API, authorization, file, invite or notification URLs here.
const SHELL = "tiscord-hybrid-shell-v1";
const bundle = /^\/assets\/index-[\w-]+\.(js|css)$/;
self.addEventListener("message", event => {
  if (event.data?.type !== "prepare-regional-shell" || !event.source?.url ||
      new URL(event.source.url).origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    const index = await fetch("/", {credentials:"omit", cache:"no-cache", redirect:"error"});
    if (!index.ok || !index.headers.get("content-type")?.includes("text/html")) return;
    const html = await index.clone().text();
    const files = Array.from(html.matchAll(/(?:src|href)="(\/assets\/index-[\w-]+\.(?:js|css))"/g), m => m[1]);
    if (!files.some(f=>f.endsWith(".js")) || !files.some(f=>f.endsWith(".css"))) return;
    await cache.addAll(files.map(path => new Request(path, {credentials:"omit", redirect:"error"})));
    await cache.put("/", index);
    for (const request of await cache.keys()) {
      const path = new URL(request.url).pathname;
      if (bundle.test(path) && !files.includes(path)) await cache.delete(request);
    }
  })().catch(() => {}));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || request.method !== "GET") return;
  if (bundle.test(url.pathname) && !url.search) {
    event.respondWith(caches.match(request, {cacheName:SHELL}).then(hit => hit || fetch(request)));
  } else if (request.mode === "navigate" && url.pathname === "/") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, {signal: AbortSignal.timeout(7000)});
        if (response.status < 500) return response;
      } catch { /* use the last complete public bundle */ }
      return await caches.match("/", {cacheName:SHELL}) || new Response(
        '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tiscord</title><h1>Tiscord is offline</h1><a href="">Reload</a>',
        { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
    })());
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
    const appWindows = windows.filter((client) => {
      try {
        const u = new URL(client.url);
        return u.origin === self.location.origin && u.pathname === "/";
      } catch {
        return false;
      }
    });
    if (appWindows.some((client) => client.visibilityState === "visible" && client.focused)) return;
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
    const existing = windows.find((client) => {
      try {
        const u = new URL(client.url);
        return u.origin === url.origin && u.pathname === "/";
      } catch {
        return false;
      }
    });
    if (existing) {
      await existing.focus();
      existing.postMessage({ type: "notification-open", url: url.href });
    } else {
      await self.clients.openWindow(url.href);
    }
  })());
});
