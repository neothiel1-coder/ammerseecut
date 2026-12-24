/* AmmerseeCut AI – Production Service Worker (Offline App Shell)
 * Works seamlessly at both root (`/`) and subpath (`/ammerseecut/`).
 * Strictly bypasses /api/v1/* so chunked video uploads and HTTP 206 Range streams
 * are never buffered or altered by the Service Worker cache.
 */

const CACHE_NAME = "ammerseecut-shell-v5";

function scopedUrl(rel) {
  return new URL(rel, self.registration.scope).toString();
}

const PRECACHE_RELS = [
  "./",
  "./offline/",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_RELS.map((rel) =>
            cache.add(new Request(scopedUrl(rel), { cache: "reload" }))
          )
        )
      )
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
            .filter((key) => key.startsWith("ammerseecut-shell-") && key !== CACHE_NAME)
            .map((staleKey) => caches.delete(staleKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  if (request.method !== "GET" || request.headers.has("range")) {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  if (
    url.pathname.includes("/api/") ||
    url.pathname.includes("/_next/webpack-hmr")
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return networkResponse;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          const cachedPage = await cache.match(request);
          if (cachedPage) return cachedPage;
          const rootShell = await cache.match(scopedUrl("./"));
          if (rootShell) return rootShell;
          const offlineFallback = await cache.match(scopedUrl("./offline/"));
          return (
            offlineFallback ||
            new Response(
              "Offline – Lokaler Schnitt ist aktiv. Für Server-Funktionen bitte WLAN verbinden.",
              {
                status: 503,
                headers: { "Content-Type": "text/plain; charset=utf-8" },
              }
            )
          );
        })
    );
    return;
  }

  if (
    url.pathname.includes("/_next/static/") ||
    url.pathname.includes("/icons/") ||
    url.pathname.endsWith("/manifest.json")
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const networkFetch = fetch(request)
          .then((res) => {
            if (res && res.ok) {
              cache.put(request, res.clone());
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
  }
});
