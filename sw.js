const CACHE_NOMBRE = "checkin-aguila-shell-v1";

// Agregar aquí cada archivo nuevo que se enlace en index.html
// y subir la versión de CACHE_NOMBRE (v1 -> v2) en el mismo commit.
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/styles.css",
  "./js/app.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
];

// Instalación: precachea el App Shell
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NOMBRE).then((cache) => cache.addAll(APP_SHELL)),
  );
  self.skipWaiting();
});

// Activación: elimina cachés de versiones anteriores
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((nombres) =>
        Promise.all(
          nombres
            .filter((nombre) => nombre !== CACHE_NOMBRE)
            .map((nombre) => caches.delete(nombre)),
        ),
      ),
  );
  self.clients.claim();
});

// Cache First: responde desde caché y, si no existe, va a la red
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  event.respondWith(
    caches.match(event.request).then((respuestaCache) => {
      return respuestaCache || fetch(event.request);
    }),
  );
});
