// Integrante 3: inicio — reutiliza el wrapper de IndexedDB de I2.
importScripts("./js/db-helper.js");
// Integrante 3: fin

// Identificadores de versión
const CACHE_STATIC_NAME = "checkin-aguila-static-v11";
const TTL_MAX_SECONDS = 24 * 60 * 60; // 24 h para rutas, puntos y checklists
const CACHE_DYNAMIC_NAME = "checkin-aguila-dynamic-v1";
const DYNAMIC_LIMIT = 30; // Máximo de registros del tablero en caché dinámica

// Agregar aquí cada archivo nuevo que se enlace en index.html
// y subir la versión de CACHE_STATIC_NAME (v1 -> v2) en el mismo commit.
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/styles.css",
  "./js/db-helper.js",
  "./js/geo-helper.js",
  "./js/camera-helper.js",
  // Integrante 4: inicio — motor de geocercas
  "./js/geocerca-helper.js",
  // Integrante 4: fin
  "./js/app.js",
  "./js/sync-ui.js",
  // Integrante 4: inicio — navegación y catálogos
  "./js/app-ui.js",
  "./js/rondin-engine.js",
  "./js/punto-ui.js",
  "./js/ticket-ui.js",
  "./js/tablero-ui.js",
  // Integrante 4: fin
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  // Integrante 4: inicio — catálogos precargados (primer arranque en modo avión)
  "./data/rutas.json",
  "./data/puntos.json",
  "./data/inspectores.json",
  // Integrante 4: fin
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

// Función recurrente FIFO
function limpiarCacheLimitado(nombreCache, maxElementos) {
  return caches.open(nombreCache).then((cache) => {
    return cache.keys().then((keys) => {
      if (keys.length > maxElementos) {
        return cache
          .delete(keys[0])
          .then(() => limpiarCacheLimitado(nombreCache, maxElementos));
      }
    });
  });
}

// Network First con inyección, tamaño limitado y contingencia TTL
function networkFirstEvolucionado(request) {
  return fetch(request)
    .then((respuestaRed) => {
      if (respuestaRed.status === 200) {
        // Transformar la respuesta inyectando el timestamp
        return crearRespuestaConTimestamp(respuestaRed).then(
          (respuestaConTimestamp) => {
            return caches.open(CACHE_DYNAMIC_NAME).then((cache) => {
              cache.put(request, respuestaConTimestamp.clone());
              // Aplicar restricción de tamaño en la caché dinámica
              limpiarCacheLimitado(CACHE_DYNAMIC_NAME, DYNAMIC_LIMIT);
              return respuestaConTimestamp;
            });
          },
        );
      }
      return respuestaRed;
    })
    .catch(() => {
      console.warn(
        "[SW] Falla de red. Verificando respaldo en caché con TTL inyectado...",
      );

      return caches.match(request).then((respuestaCache) => {
        // Validar existencia Y frescura del timestamp inyectado
        if (
          respuestaCache &&
          esRespuestaFresca(respuestaCache, TTL_MAX_SECONDS)
        ) {
          return respuestaCache;
        }

        // Fallback si no hay red y los datos cacheados expiraron
        return new Response(
          JSON.stringify({
            error: true,
            mensaje:
              "La conexión falló y los datos locales han expirado o no existen.",
          }),
          { headers: { "Content-Type": "application/json" } },
        );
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
  const listaBlanca = [CACHE_STATIC_NAME, CACHE_DYNAMIC_NAME];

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

  // API simulada (historial y tablero de tickets) -> Network First con FIFO
  if (url.hostname.includes("jsonplaceholder.typicode.com")) {
    event.respondWith(networkFirstEvolucionado(event.request));
    return;
  }

  // Integrante 4: inicio — el repositorio no trae archivo .ico. Se responde
  // con el icono precacheado para no generar 404 ni promesas rechazadas.
  if (url.pathname.endsWith("/favicon.ico")) {
    event.respondWith(
      caches.match("./icons/icon-192.png").then((icono) => {
        return icono || new Response(null, { status: 404 });
      }),
    );
    return;
  }
  // Integrante 4: fin — favicon

  // App Shell -> Cache First (precacheado en el install, sin TTL)
  // Integrante 4: inicio — si falla la red y no hay copia, se responde con
  // 404 en vez de rechazar la promesa (evita "Uncaught (in promise)").
  event.respondWith(
    caches.match(event.request).then((respuestaCache) => {
      if (respuestaCache) return respuestaCache;
      return fetch(event.request).catch(() => new Response(null, { status: 404 }));
    }),
  );
  // Integrante 4: fin — tolerancia de la rama por defecto
});

// Integrante 3: inicio — sincronización en segundo plano y postMessage.
// No se redeclaran DB_NOMBRE, DB_VERSION ni los stores: los aporta db-helper.js.
const API_SYNC_URL = "https://jsonplaceholder.typicode.com/posts";
const SYNC_TAG = "sync-outbox";
const STORES_SYNC = [STORE_OUTBOX_RONDINES, STORE_ORDENES_MANTENIMIENTO];

let syncEnCurso = null;

function configurarStore(nombreStore) {
  if (nombreStore === STORE_ORDENES_MANTENIMIENTO) {
    return {
      nombre: nombreStore,
      clave: "folioTicket",
      listarPendientes: listarTicketsPorEstado,
      marcarSincronizado: actualizarEstadoTicket,
    };
  }

  return {
    nombre: nombreStore,
    clave: "folioRondin",
    listarPendientes: listarRondinesPorEstado,
    marcarSincronizado: actualizarEstadoRondin,
  };
}

function notificarClientes(mensaje) {
  return self.clients
    .matchAll({ type: "window", includeUncontrolled: true })
    .then(function (clientes) {
      clientes.forEach(function (cliente) {
        cliente.postMessage(mensaje);
      });
    });
}

function contarPendientes() {
  return Promise.all([
    listarRondinesPorEstado(ESTADO_PENDIENTE),
    listarTicketsPorEstado(ESTADO_PENDIENTE),
  ])
    .then(function (listas) {
      return listas[0].length + listas[1].length;
    })
    .catch(function (error) {
      console.error("[SW-Sync] No fue posible contar pendientes:", error);
      return 0;
    });
}

function sincronizarStore(nombreStore) {
  const config = configurarStore(nombreStore);
  let enviados = 0;
  const fallidos = [];

  return config
    .listarPendientes(ESTADO_PENDIENTE)
    .then(function (registros) {
      // Envío secuencial para respetar el orden de la cola.
      const secuencia = registros.reduce(function (cadena, registro) {
        return cadena.then(function () {
          const folio = registro[config.clave];
          const cuerpo = {
            title: nombreStore + ":" + folio,
            body: JSON.stringify({
              tipo: nombreStore,
              folio: folio,
              registro: registro,
            }),
            tipo: nombreStore,
            folio: folio,
            registro: registro,
          };

          return fetch(API_SYNC_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(cuerpo),
          })
            .then(function (respuesta) {
              if (!respuesta.ok) {
                throw new Error("Respuesta HTTP " + respuesta.status);
              }
              return config.marcarSincronizado(folio, ESTADO_SINCRONIZADO);
            })
            .then(function () {
              enviados++;
            })
            .catch(function (error) {
              fallidos.push({
                folio: folio,
                mensaje: (error && error.message) || "Error desconocido",
              });
            });
        });
      }, Promise.resolve());

      return secuencia;
    })
    .then(function () {
      return { store: nombreStore, enviados: enviados, fallidos: fallidos };
    });
}

function sincronizarOutbox() {
  if (syncEnCurso) {
    return syncEnCurso;
  }

  syncEnCurso = notificarClientes({
    tipo: "SYNC_INICIADO",
    timestamp: Date.now(),
  })
    .then(function () {
      return Promise.all(STORES_SYNC.map(sincronizarStore));
    })
    .then(function (resultados) {
      const fallidos = resultados.reduce(function (acumulado, resultado) {
        return acumulado.concat(resultado.fallidos);
      }, []);

      if (fallidos.length > 0) {
        const error = new Error(
          "No se pudieron sincronizar " + fallidos.length + " registro(s).",
        );
        error.detalle = fallidos;
        throw error;
      }

      return contarPendientes().then(function (pendientes) {
        return notificarClientes({
          tipo: "SYNC_COMPLETADO",
          resultados: resultados,
          pendientes: pendientes,
          timestamp: Date.now(),
        });
      });
    })
    .catch(function (error) {
      return contarPendientes().then(function (pendientes) {
        return notificarClientes({
          tipo: "SYNC_ERROR",
          mensaje: (error && error.message) || "Fallo de sincronización.",
          detalle: (error && error.detalle) || [],
          pendientes: pendientes,
          timestamp: Date.now(),
        }).then(function () {
          // Se relanza para que el navegador reintente el evento sync.
          throw error;
        });
      });
    })
    .then(
      function (resultado) {
        syncEnCurso = null;
        return resultado;
      },
      function (error) {
        syncEnCurso = null;
        throw error;
      },
    );

  return syncEnCurso;
}

self.addEventListener("sync", function (evento) {
  if (evento.tag === SYNC_TAG) {
    evento.waitUntil(sincronizarOutbox());
  }
});

self.addEventListener("message", function (evento) {
  const datos = evento.data || {};

  if (datos.tipo === "SOLICITAR_SYNC") {
    evento.waitUntil(
      sincronizarOutbox().catch(function (error) {
        console.error("[SW-Sync] Falla en sincronización manual:", error);
      }),
    );
    return;
  }

  if (datos.tipo === "CONSULTAR_ESTADO") {
    evento.waitUntil(
      contarPendientes().then(function (pendientes) {
        return notificarClientes({
          tipo: "SYNC_ESTADO",
          pendientes: pendientes,
          timestamp: Date.now(),
        });
      }),
    );
  }
});
// Integrante 3: fin — sincronización en segundo plano y postMessage.
