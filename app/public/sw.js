// Opens the app instantly from this device, even with no signal, and shows reminders.
const CACHE = "home-1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

async function refresh(req, cache) {
  const res = await fetch(req);
  if (!res.ok || res.redirected || !(res.headers.get("Content-Type") || "").includes("text/html")) return res;
  // Save the files a new version needs before switching to it.
  const files = (await res.clone().text()).match(/\/assets\/[^"')\s]+/g) || [];
  await Promise.all(files.map(async (f) => (await cache.match(f)) || cache.add(f)));
  await cache.put(req.url.split("#")[0], res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (e.request.mode === "navigate" && /^\/h\/[\w-]{32}$/.test(url.pathname)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const saved = await cache.match(url.origin + url.pathname);
      const fresh = refresh(new Request(url.origin + url.pathname, { credentials: "same-origin" }), cache);
      if (!saved) return fresh;
      e.waitUntil(fresh.catch(() => {}));
      return saved;
    })());
  } else if (/^\/(assets\/|api\/thumb\/|icon)/.test(url.pathname)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const saved = await cache.match(e.request);
      if (saved) return saved;
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    })());
  }
});

self.addEventListener("message", (e) => {
  if (e.data === "forget") e.waitUntil(caches.delete(CACHE));
  // Sent once the app is open, so it also works offline after the very first visit.
  if (e.data && e.data.keep) e.waitUntil(caches.open(CACHE).then((c) => refresh(new Request(e.data.keep, { credentials: "same-origin" }), c)).catch(() => {}));
});

self.addEventListener("push", (e) => {
  const m = e.data ? e.data.json() : { title: "Home and baby" };
  e.waitUntil(self.registration.showNotification(m.title, {
    body: m.body, tag: m.tag, icon: "/icon-192.png", badge: "/icon-badge.png", data: m.go || "today",
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!open) return self.clients.openWindow("/#" + e.notification.data);
    open.postMessage({ go: e.notification.data });
    return open.focus();
  })());
});
