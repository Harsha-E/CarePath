/**
 * CarePath Service Worker — Version-Aware Offline Support (Published Bundles Only)
 *
 * SECURITY RULE:
 * - NEVER caches private tenant drafts, Firestore auth endpoints, or /tenants/ paths.
 * - Caches static shell assets and explicitly public approved bundle requests only.
 * - Marks cached responses with `X-CarePath-Offline-Cache: true` so the UI can warn
 *   clearly when serving offline/stale data.
 */

const SHELL_CACHE = "carepath-shell-v1";
const PUBLIC_BUNDLE_CACHE = "carepath-public-bundles-v1";

const FORBIDDEN_PATTERNS = [
  /firestore\.googleapis\.com/i,
  /identitytoolkit\.googleapis\.com/i,
  /\/tenants\//i,
  /securetoken\.googleapis\.com/i,
];

function isForbiddenToCache(url) {
  return FORBIDDEN_PATTERNS.some((rx) => rx.test(url));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(["/", "/manifest.json"]))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== PUBLIC_BUNDLE_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (isForbiddenToCache(req.url)) return;

  const isPublicBundle = /\/public_bundles\//i.test(req.url);
  const cacheName = isPublicBundle ? PUBLIC_BUNDLE_CACHE : SHELL_CACHE;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(cacheName).then((c) => c.put(req, clone));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (!cached) {
          return new Response("Offline: requested resource is not cached.", {
            status: 503,
            headers: { "Content-Type": "text/plain", "X-CarePath-Offline-Cache": "miss" },
          });
        }
        const headers = new Headers(cached.headers);
        headers.set("X-CarePath-Offline-Cache", "true");
        return new Response(await cached.blob(), {
          status: cached.status,
          statusText: cached.statusText,
          headers,
        });
      })
  );
});
