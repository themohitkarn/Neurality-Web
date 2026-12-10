const CACHE_VERSION = "v5-local-fonts";
const STATIC_CACHE = `neurality-static-${CACHE_VERSION}`;
const RUNTIME_CACHE = `neurality-runtime-${CACHE_VERSION}`;
const MEDIA_CACHE = `neurality-media-${CACHE_VERSION}`;
const OFFLINE_URL = "/index.html";

const ASSETS_TO_CACHE = [
  "/",
  "/index.html",
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
];

const API_PATTERNS = ["/api/", "socket.io", "/sockjs-node"];

const isApiRequest = (url) => API_PATTERNS.some((pattern) => url.includes(pattern));

const isCacheableResponse = (response) =>
  response && (response.ok || response.type === "opaque");

const putSafe = async (cacheName, request, response) => {
  if (!isCacheableResponse(response)) return;

  const cacheControl = (response.headers.get("cache-control") || "").toLowerCase();
  if (cacheControl.includes("private") || cacheControl.includes("no-store")) return;

  const contentType = response.headers.get("content-type") || "";
  const pathname = new URL(request.url).pathname;
  const isJsRequest = pathname.endsWith(".js");
  const isCssRequest = pathname.endsWith(".css");

  if (isJsRequest && contentType && !contentType.includes("javascript")) return;
  if (isCssRequest && contentType && !contentType.includes("css")) return;

  const cache = await caches.open(cacheName);
  await cache.put(request, response.clone());
};

const staleWhileRevalidate = async (event, cacheName) => {
  const cached = await caches.match(event.request);
  const networkPromise = fetch(event.request)
    .then(async (response) => {
      await putSafe(cacheName, event.request, response);
      return response;
    })
    .catch(() => cached);

  return cached || networkPromise;
};

const cacheFirst = async (event, cacheName) => {
  const cached = await caches.match(event.request);
  if (cached) return cached;

  const response = await fetch(event.request);
  await putSafe(cacheName, event.request, response);
  return response;
};

const networkFirst = async (event, cacheName) => {
  try {
    const response = await fetch(event.request);
    await putSafe(cacheName, event.request, response);
    return response;
  } catch (_) {
    const cached = await caches.match(event.request);
    if (cached) return cached;
    if (event.request.mode === "navigate") return caches.match(OFFLINE_URL);
    return Response.error();
  }
};

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(ASSETS_TO_CACHE)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  const currentCaches = new Set([STATIC_CACHE, RUNTIME_CACHE, MEDIA_CACHE]);
  event.waitUntil(
    caches.keys().then((cacheNames) =>
      Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName.startsWith("neurality-") && !currentCaches.has(cacheName)) {
            return caches.delete(cacheName);
          }
          return undefined;
        }),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || isApiRequest(event.request.url)) {
    return;
  }

  const { request } = event;
  // Cross-origin requests are left to the browser and are never intercepted or cached.
  if (new URL(request.url).origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(event, RUNTIME_CACHE));
    return;
  }

  if (["script", "style", "worker", "manifest"].includes(request.destination)) {
    event.respondWith(staleWhileRevalidate(event, STATIC_CACHE));
    return;
  }

  if (["image", "font"].includes(request.destination)) {
    event.respondWith(cacheFirst(event, MEDIA_CACHE));
    return;
  }

  event.respondWith(networkFirst(event, RUNTIME_CACHE));
});
