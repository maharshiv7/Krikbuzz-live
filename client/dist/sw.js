const CACHE_VERSION = "98d7f289584a";
const CACHE_NAME = `krikbuzz-shell-${CACHE_VERSION}`;
const PRECACHE_URLS = ["/","/assets/index-C8BD4DcI.js","/assets/index-CnmiR08L.css","/favicon.svg","/icons/icon-192.png","/icons/icon-512.png","/index.html","/manifest.webmanifest"];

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
