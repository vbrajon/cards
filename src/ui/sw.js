const CACHE = "cartes-pwa-v35";
const TAROT_ASSET_VER = "2";
const TAROT_IMAGES = [
  `./tarot/00_Excuse.webp?v=${TAROT_ASSET_VER}`,
  ...Array.from({ length: 21 }, (_, i) => `./tarot/${String(i + 1).padStart(2, "0")}_Atout.webp?v=${TAROT_ASSET_VER}`),
  ...["Spades", "Hearts", "Diamonds", "Clubs"].flatMap((suit) =>
    ["11", "12", "13", "14"].map((r) => `./tarot/${suit}${r}.webp?v=${TAROT_ASSET_VER}`)
  ),
];
const APP_SHELL = [
  "./",
  "./index.html",
  "./cards.js",
  "./engine.js",
  "./wood.webp",
  "./manifest.webmanifest",
  "./icons/favicon.svg",
  "./icons/favicon.png",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  ...TAROT_IMAGES,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.pathname.endsWith("/sw.js")) return;

  if (url.pathname.includes("/tarot/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(request, clone));
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(request, clone));
        }
        return res;
      })
      .catch(() => caches.match(request))
  );
});
