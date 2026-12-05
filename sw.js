// Fragmento A: Identificadores de versión
const CACHE_STATIC_NAME = "checkin-aguila-static-v1";
const TTL_MAX_SECONDS = 24 * 60 * 60; // 24 h para rutas, puntos y checklists

// Agregar aquí cada archivo nuevo que se enlace en index.html
// y subir la versión de CACHE_STATIC_NAME (v1 -> v2) en el mismo commit.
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

// Inyector de cabecera personalizada
function crearRespuestaConTimestamp(respuestaOriginal) {
  // 1. Copiar las cabeceras originales de la respuesta
  const nuevasCabeceras = new Headers(respuestaOriginal.headers);

  // 2. Inyectar nuestra cabecera personalizada con la fecha/hora actual
  nuevasCabeceras.append("x-sw-timestamp", Date.now().toString());

  // 3. Leer el cuerpo como Blob y reconstruir el objeto Response
  return respuestaOriginal.blob().then((cuerpoBlob) => {
    return new Response(cuerpoBlob, {
      status: respuestaOriginal.status,
      statusText: respuestaOriginal.statusText,
      headers: nuevasCabeceras,
    });
  });
}

// Evaluador de frescura temporal (TTL)
function esRespuestaFresca(respuesta, maxSegundos) {
  if (!respuesta) return false;

  const timestampGuardado = respuesta.headers.get("x-sw-timestamp");
  if (!timestampGuardado) return false; // Sin timestamp inyectado se considera obsoleta

  const fechaGuardada = parseInt(timestampGuardado, 10);
  const fechaActual = Date.now();
  const diferenciaSegundos = (fechaActual - fechaGuardada) / 1000;

  console.log(
    `[SW] Edad del recurso inyectado: ${diferenciaSegundos.toFixed(1)}s (Máximo permitido: ${maxSegundos}s)`,
  );

  return diferenciaSegundos < maxSegundos;
}

// Cache First con inyección y validación de TTL (catálogos)
function cacheFirstEvolucionado(request) {
  return caches.match(request).then((respuestaCache) => {
    // 1. Evaluar si existe en caché y si aún está fresca según el TTL inyectado
    if (respuestaCache && esRespuestaFresca(respuestaCache, TTL_MAX_SECONDS)) {
      return respuestaCache;
    }

    console.log(
      "[SW] Recurso no disponible o expirado. Solicitando a la red:",
      request.url,
    );

    // 2. Si falló la caché o expiró, salir a la red
    return fetch(request)
      .then((respuestaRed) => {
        // Inyectar timestamp antes de almacenar en la Cache API
        return crearRespuestaConTimestamp(respuestaRed).then(
          (respuestaConTimestamp) => {
            return caches.open(CACHE_STATIC_NAME).then((cache) => {
              cache.put(request, respuestaConTimestamp.clone());
              return respuestaConTimestamp;
            });
          },
        );
      })
      .catch((error) => {
        // Adaptación del proyecto: sin red, entregar la copia vencida
        // para seguir operando 100% offline durante el turno
        if (respuestaCache) return respuestaCache;
        throw error;
      });
  });
}

// Instalación: precachea el App Shell
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_STATIC_NAME).then((cache) => cache.addAll(APP_SHELL)),
  );
  self.skipWaiting();
});

// Limpieza de contenedores obsoletos
self.addEventListener("activate", (event) => {
  const listaBlanca = [CACHE_STATIC_NAME];

  event.waitUntil(
    caches
      .keys()
      .then((nombresCaches) => {
        return Promise.all(
          nombresCaches.map((nombreCache) => {
            if (!listaBlanca.includes(nombreCache)) {
              console.log("[SW] Purgando contenedor obsoleto:", nombreCache);
              return caches.delete(nombreCache);
            }
          }),
        );
      })
      .then(() => self.clients.claim()),
  );
});

// Registro de rutas
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // Catálogos (rutas, puntos, inspectores) -> Cache First con TTL
  if (url.origin === location.origin && url.pathname.includes("/data/")) {
    event.respondWith(cacheFirstEvolucionado(event.request));
    return;
  }

  // App Shell -> Cache First (precacheado en el install, sin TTL)
  event.respondWith(
    caches.match(event.request).then((respuestaCache) => {
      return respuestaCache || fetch(event.request);
    }),
  );
});
