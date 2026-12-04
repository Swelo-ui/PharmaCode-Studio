/* PharmaCode Studio Service Worker — App Shell + Offline Support */
const CACHE_NAME = "pharmacode-studio-pwa-v6";
const APP_SHELL = [
  "/",
  "/index.html",
  "/phonecam.html",
  "/app.js",
  "/smart_ink.js",
  "/webcam_studio.js",
  "/pdfs.json",
  "/manifest.webmanifest",
  "/logo.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/vendor/pdf.min.js",
  "/vendor/pdf.worker.min.js",
  "/vendor/perfect-freehand.js",
  "/vendor/peerjs.min.js",
  "/vendor/qrcode.min.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept live backend APIs, recordings streams, or Drive proxy
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/recordings/") ||
    url.pathname === "/drive-proxy"
  ) {
    return;
  }

  // Network-first with cache bypass so updates reflect immediately in installed PWAs
  event.respondWith(
    fetch(new Request(req, { cache: "no-store" }))
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match("/index.html")))
  );
});
