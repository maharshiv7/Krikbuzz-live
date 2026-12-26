const CACHE_VERSION = "__KRIKBUZZ_BUILD_VERSION__";
const CACHE_NAME = `krikbuzz-shell-${CACHE_VERSION}`;
const PRECACHE_URLS = __KRIKBUZZ_PRECACHE_URLS__;

function shouldIgnoreRequest(request, url) {
  if (request.method !== "GET") {
    return true;
  }
  if (url.origin !== self.location.origin) {
    return true;
  }
  if (request.headers.has("authorization")) {
    return true;
  }
  if (url.pathname === "/sw.js" || url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) {
    return true;
  }
  return false;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("krikbuzz-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(async () => {
        // Also prune any stale non-precache URLs (e.g. old removed match routes).
        const cache = await caches.open(CACHE_NAME);
        const requests = await cache.keys();
        const allowedSet = new Set(PRECACHE_URLS);
        await Promise.all(
          requests
            .filter((req) => !allowedSet.has(new URL(req.url).pathname))
            .map((req) => cache.delete(req))
        );
      })
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (shouldIgnoreRequest(request, url)) {
    return;
  }

  // Navigations use Network-First so new deploys never stay stuck behind cached HTML.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(new Request(request, { cache: "no-store" }))
        .then((response) => {
          const contentType = response?.headers?.get("content-type") || "";
          if (response && response.ok && response.type === "basic" && contentType.includes("text/html")) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put("/index.html", copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match("/index.html");
          return cached || Response.error();
        })
    );
    return;
  }

  // Same-origin static assets (hashed JS/CSS, icons, manifest) use Cache-First with network fallback.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        return cached;
      }
      return fetch(request).then((response) => {
        if (response && response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {
      title: "WICKET!",
      body: event.data ? event.data.text() : "A wicket just fell.",
    };
  }

  const title = payload.title || "WICKET! Krikbuzz Live";
  const options = {
    body: payload.body || "Tap to open the live match.",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: payload.tag || "wicket-alert",
    renotify: true,
    data: {
      url: payload.url || "/matches/demo",
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification.data?.url || "/matches/demo";
  const targetUrl = new URL(rawUrl, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin) && "focus" in client) {
            if ("navigate" in client && client.url !== targetUrl) {
              try {
                await client.navigate(targetUrl);
              } catch {
                // Focus existing window even if navigate is disallowed.
              }
            }
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return null;
      })
  );
});
