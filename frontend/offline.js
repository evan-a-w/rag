// Build injects a content version and an exact list of public assets.
// Requests for data, credentials or other URLs never enter this cache.
const files = new Set(shell);
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(version).then((cache) => cache.addAll(shell)));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith("rag-shell-") && key !== version) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== location.origin ||
    url.search ||
    !files.has(url.pathname) ||
    request.headers.has("authorization")
  )
    return;
  event.respondWith(
    caches.open(version).then(async (cache) => (await cache.match(url.pathname)) ?? fetch(request)),
  );
});
