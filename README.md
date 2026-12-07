# CheckIn Águila

PWA offline-first para el control de rondines de seguridad, mantenimiento preventivo y auditoría de infraestructura en zonas sin señal (sótanos, cuartos de máquinas, áreas perimetrales).

**Asignatura:** Desarrollo de Aplicaciones Web Progresivas (PWA)
**Demo:** https://angelmugiwara.github.io/checkin-aguila/

## Restricciones del proyecto

- 100% JavaScript Vanilla: sin frameworks ni librerías (Workbox, Dexie, idb, etc.).
- Sin `async/await`: toda la asincronía usa `new Promise()`, `.then()`, `.catch()` y `Promise.all()`.
- Despliegue en GitHub Pages con rutas relativas (`./`).

## Estructura del proyecto

```
checkin-aguila/
├── index.html           App Shell (una sola página con 5 vistas)
├── manifest.json        Configuración de instalación
├── sw.js                Service Worker (en la raíz para controlar toda la app)
├── css/styles.css       Sistema visual base mobile-first
├── js/
│   ├── app.js              UI, eventos, registro del SW e instalación (I1)
│   ├── db-helper.js        Persistencia en IndexedDB (I2)
│   ├── geo-helper.js       Geolocalización (I3)
│   ├── camera-helper.js    Cámara y evidencia fotográfica (I3)
│   ├── sync-ui.js          UI de red, sincronización, GPS y cámara (I3)
│   ├── geocerca-helper.js  Haversine y validación de geocerca (I4)
│   ├── app-ui.js           Catálogos y navegación entre vistas (I4)
│   ├── rondin-engine.js    Sesión, folios, timestamps y outbox (I4)
│   ├── punto-ui.js         Punto de control: geocerca, Plan B y checklist (I4)
│   ├── ticket-ui.js        Orden de mantenimiento con evidencia (I4)
│   └── tablero-ui.js       Tablero de supervisión por turno (I4)
├── data/                Catálogos (API simulada estática)
│   ├── rutas.json
│   ├── puntos.json
│   └── inspectores.json
└── icons/               Íconos 192, 512 y apple-touch-icon (180)
```

## Ejecución local

1. Abrir la carpeta con Live Server (VS Code).
2. Entrar a `http://127.0.0.1:5500/index.html`.

El Service Worker solo se registra en `localhost` o HTTPS. Para probar en un teléfono físico hay que usar la URL de GitHub Pages.

---

## 1. Arquitectura base, Cache API e instalabilidad (Integrante 1)

### App Shell

`index.html` es una sola página con cinco vistas (`vista-inicio`, `vista-punto`, `vista-ticket`, `vista-outbox`, `vista-tablero`) que se muestran u ocultan con el atributo `hidden`. Todo el App Shell se precachea en el evento `install`, por lo que la app abre en Modo Avión.

### Estrategias de caché (`sw.js`)

| Recurso                                                       | Estrategia                 | Caché                       | Control                         |
| ------------------------------------------------------------- | -------------------------- | --------------------------- | ------------------------------- |
| App Shell (HTML, CSS, JS, íconos)                             | Cache First                | `checkin-aguila-static-v2`  | Versión del nombre de la caché  |
| Catálogos de `data/` (rutas, puntos, checklists, inspectores) | Cache First con TTL        | `checkin-aguila-static-v2`  | Cabecera `x-sw-timestamp`, 24 h |
| API simulada (historial y tablero de tickets)                 | Network First con fallback | `checkin-aguila-dynamic-v1` | FIFO de 30 registros y TTL      |

**Cache First con TTL.** Las respuestas de `fetch()` son inmutables, así que el SW copia sus cabeceras en un `new Headers()`, inyecta `x-sw-timestamp` con `Date.now()` y reconstruye la respuesta con `new Response()`. Al leerla, `esRespuestaFresca()` compara su edad con el TTL de 24 h. Si venció, se intenta actualizar desde la red; si no hay red, se entrega la copia vencida para que el inspector siga operando durante todo el turno.

**Network First con FIFO.** El tablero cambia constantemente, así que primero se consulta la red. Cada respuesta exitosa se guarda con timestamp y luego `limpiarCacheLimitado()` borra la entrada más antigua (`keys[0]`, orden de inserción) hasta dejar 30. Sin red, se usa la copia si está dentro del TTL; si no, se responde un JSON de contingencia con `error: true`.

**Versionamiento.** Al cambiar un archivo del App Shell hay que subir la versión de `CACHE_STATIC_NAME`. El evento `activate` purga toda caché que no esté en la `listaBlanca`.

> Al enlazar un script nuevo en `index.html`, agregar su ruta a `APP_SHELL` en `sw.js` y subir la versión en el mismo commit. Si una ruta no existe, `cache.addAll()` falla y el SW no se instala.

### Instalabilidad

- `manifest.json` con `display: "standalone"`, `start_url: "./index.html"` y `scope: "./"`, relativos para funcionar en el subdirectorio de GitHub Pages.
- **Android / Chrome:** se captura `beforeinstallprompt` para mostrar un botón propio de instalación.
- **iOS / Safari:** no existe `beforeinstallprompt`. Por detección de características (`'onbeforeinstallprompt' in window`, no por `userAgent`) se muestra la guía manual: Compartir, Agregar a inicio. Instalar la app también evita que Safari borre IndexedDB tras 7 días sin uso.
- `<link rel="apple-touch-icon">` para el ícono en la pantalla de inicio de iOS.
- `<video autoplay playsinline muted>` para evitar que WebKit abra la cámara en pantalla completa.

---

## 2. Persistencia: IndexedDB y patrón Outbox (Integrante 2)

### Base de datos y esquema

- Base IndexedDB: `checkin-aguila-db`, versión `1`.
- Apertura con `abrirDB()` mediante una promesa (`new Promise()`), con manejo de eventos de éxito y error de IndexedDB.
- En `onupgradeneeded` se crea/verifica el esquema (solo si no existe cada store/índice). Se manejan errores de apertura/actualización, `onblocked` y `versionchange` (cierra la conexión cuando otra pestaña solicita una versión nueva).

| Object Store | keyPath | Índices | Uso |
| --- | --- | --- | --- |
| `rutas_control` | `idRuta` | (sin índices adicionales) | Catálogo local de rutas |
| `checklists_zona` | `idPunto` | (sin índices adicionales) | Catálogo local de puntos de control/checklist |
| `outbox_rondines` | `folioRondin` | `estado`, `fechaCreacion` (no únicos) | Registros de rondín pendientes de sincronización |
| `ordenes_mantenimiento` | `folioTicket` | `estado`, `fechaCreacion` (no únicos) | Tickets de mantenimiento pendientes de sincronización |

### Operaciones implementadas (`js/db-helper.js`)

**Outbox de rondines (`outbox_rondines`):**
- `agregarRondin(registro)` (alta con `add()`, no sobrescribe folios duplicados)
- `obtenerRondinPorFolio(folio)` (`get()`)
- `listarRondines()` (`getAll()`)
- `listarRondinesPorEstado(estado)` (consulta por índice `estado`)
- `actualizarEstadoRondin(folio, nuevoEstado)` (lee con `get()` y actualiza con `put()` en la misma transacción)

**Outbox de tickets (`ordenes_mantenimiento`):**
- `agregarTicket(registro)`
- `obtenerTicketPorFolio(folio)`
- `listarTickets()`
- `listarTicketsPorEstado(estado)`
- `actualizarEstadoTicket(folio, nuevoEstado)`

**Catálogos (rutas y puntos):**
- Rutas: `guardarRuta(registro)`, `guardarRutas(registros)`, `obtenerRutaPorId(idRuta)`, `listarRutas()`
- Puntos: `guardarPunto(registro)`, `guardarPuntos(registros)`, `obtenerPuntoPorId(idPunto)`, `listarPuntos()`
- Los catálogos usan `put()` para guardar/actualizar. Las operaciones por lote (`guardarRutas` / `guardarPuntos`) se ejecutan en una sola transacción `readwrite`.

### Estados y reglas de transición

Estados permitidos: `pendiente`, `sincronizado`, `escalado`.

- Al crear un rondín/ticket, el estado inicial debe ser `pendiente`. Si `estado` viene ausente, `undefined` o `null`, se asigna automáticamente `pendiente`.
- Se rechaza cualquier otro estado inicial.
- `actualizarEstadoRondin` / `actualizarEstadoTicket` solo permiten transición desde `pendiente` hacia `sincronizado` o `escalado`.
- No se permite cambiar el estado de registros que ya están `sincronizado` o `escalado`. Las operaciones disponibles no permiten reactivar estos registros.
- Las funciones de actualización de estado solo cambian `estado`; no modifican el contenido del registro.

### Validaciones, transacciones y errores

- Validación de objeto plano válido para registros.
- Validación de identificadores/folios obligatorios (cadena no vacía): `idRuta`, `idPunto`, `folioRondin`, `folioTicket`.
- Validación básica de catálogos: ruta requiere `nombreRuta` y `puntosOrdenados` (arreglo); punto requiere `nombrePunto`, `codigoZona` y `checklistItems` (arreglo).
- Prevención de duplicados en outbox: altas con `add()` y manejo de `ConstraintError` (folio duplicado).
- En lotes de catálogos se rechazan IDs duplicados dentro del mismo arreglo antes de escribir.
- Lecturas en transacciones `readonly`; escrituras/actualizaciones en `readwrite`.
- Las escrituras resuelven cuando la transacción termina correctamente (`tx.oncomplete`).
- Las lecturas capturan el resultado en `request.onsuccess` y resuelven en `tx.oncomplete`.
- Manejo de errores en `request.onerror`, `tx.onerror` y `tx.onabort`; en actualizaciones de estado se aborta la transacción ante validaciones que impiden continuar y se protege `store.put()` ante errores síncronos.
- La conexión a IndexedDB se cierra al finalizar cada operación (`finally`).

### Integración en la app (fase actual)

- `index.html` carga `./js/db-helper.js` antes de `./js/app.js`.
- `sw.js` incluye `./js/db-helper.js` en `APP_SHELL` y usa la caché estática `checkin-aguila-static-v2`.
- Implementación en JavaScript Vanilla con Promises (`new Promise()`, `.then()`, `.catch()`, `.finally()`), sin `async/await` ni librerías externas.
- Esta fase no implementa Background Sync ni sincronización con servidor; solo deja preparada la persistencia local y el manejo de estados para la integración posterior.

## 3. Sincronización en segundo plano y hardware (Integrante 3)

### 3.1 Módulos entregados

| Archivo | Responsabilidad |
| --- | --- |
| `js/geo-helper.js` | Ubicación, calidad de señal y apoyo al Plan B. No calcula distancias (Haversine es de I4). |
| `js/camera-helper.js` | Captura, compresión RN-06, fallback de archivo y liberación inmediata del stream. |
| `js/sync-ui.js` | Orquestación de UI de red, sincronización, GPS y cámara. Se carga después de `app.js`. |
| `sw.js` (bloque de I3) | `importScripts("./js/db-helper.js")`, evento `sync`, `postMessage` y despacho del Outbox. |

`js/app.js` (I1) y `js/db-helper.js` (I2) **no se modificaron**: `sync-ui.js` existe justamente para no tocar el archivo de I1 y el wrapper de IndexedDB se consume tal cual.

### 3.2 Background Sync en `sw.js`

El Service Worker importa el wrapper de I2 con `importScripts("./js/db-helper.js")` y reutiliza su API real:

| Necesidad | Función usada |
| --- | --- |
| Leer pendientes de rondines | `listarRondinesPorEstado("pendiente")` |
| Leer pendientes de tickets | `listarTicketsPorEstado("pendiente")` |
| Marcar un rondín | `actualizarEstadoRondin(folio, "sincronizado")` |
| Marcar un ticket | `actualizarEstadoTicket(folio, "sincronizado")` |
| Contar pendientes | `Promise.all` de ambas listas y `.length` |

Flujo de una sincronización:

1. Se recibe el evento `sync` con la etiqueta `sync-outbox` (o un `SOLICITAR_SYNC` por `postMessage`).
2. Se notifica `SYNC_INICIADO` a las ventanas abiertas.
3. Se procesan los dos stores en paralelo con `Promise.all`, enviando cada registro de forma secuencial con `fetch(API_SYNC_URL, { method: "POST" })`.
4. Cada registro enviado con `respuesta.ok` se marca como `sincronizado`; al dejar de estar `pendiente` deja de listarse, por lo que no se reenvía.
5. Si un registro falla, se acumula en `fallidos`, permanece `pendiente` y se relanza el error para que el navegador reintente el evento `sync`.
6. Sin fallos se notifica `SYNC_COMPLETADO`; con fallos se notifica `SYNC_ERROR` y se vuelve a lanzar el error.
7. La variable `syncEnCurso` devuelve la misma promesa si se pide otra sincronización mientras hay una activa, para no duplicar POST.

> **Contrato de I2:** solo existe el campo `estado` (`pendiente`, `sincronizado`, `escalado`). No existen `fechaSync`, `intentosSync` ni `ultimoErrorSync`; un registro fallido se queda en `pendiente` y el reintento lo controla el navegador.

### 3.3 Protocolo `postMessage` (SW → app)

| `tipo` | Cuándo se emite | Datos |
| --- | --- | --- |
| `SYNC_INICIADO` | Al comenzar una sincronización | `timestamp` |
| `SYNC_COMPLETADO` | Al terminar sin fallos | `resultados`, `pendientes`, `timestamp` |
| `SYNC_ERROR` | Si falla la red o algún registro | `mensaje`, `detalle`, `pendientes`, `timestamp` |
| `SYNC_ESTADO` | Respuesta a `CONSULTAR_ESTADO` | `pendientes`, `timestamp` |

La app escucha estos cuatro mensajes y actualiza `#sync-estado`, `#sync-pendientes` y `#sync-badge`. Además emite el evento `outbox:actualizado` para que otros módulos refresquen su UI.

### 3.4 Fallback para Safari/iOS

Si existe `SyncManager`, `sync-ui.js` registra `registro.sync.register("sync-outbox")`. Si no existe (o el registro falla), usa `SOLICITAR_SYNC` por `postMessage`. **Nunca se usan las dos vías en el mismo intento** para no duplicar POST.

Como respaldo adicional se sincroniza en `online`, en `visibilitychange` cuando la app vuelve a primer plano y en `load`, más el botón manual “Sincronizar ahora”.

### 3.5 `geo-helper.js`

Namespace `window.GeoHelper`, sin Haversine:

| Función | Resultado |
| --- | --- |
| `obtenerUbicacionActual(opciones)` | `Promise<{latitud, longitud, precisionMetros, timestamp}>` |
| `obtenerUbicacionParaPunto(punto)` | `{ok:true, ..., calidad, requierePlanB}` o `{ok:false, codigo, mensaje, requierePlanB}` |
| `evaluarCalidadSenal(precisionMetros)` | `"valida"` (≤40 m), `"baja"` (41–100 m), `"invalida"` (>100 m) |
| `consultarEstadoPermisoGeo()` | `Promise<"granted" \| "denied" \| "prompt">` |
| `traducirErrorGeolocalizacion(error)` | Mensaje para el inspector |

- Opciones por defecto: `enableHighAccuracy: true`, `timeout: 15000`, `maximumAge: 0`.
- Códigos de error conservados: `PERMISSION_DENIED`, `POSITION_UNAVAILABLE`, `TIMEOUT`, `SIN_GPS`, `SIN_PUNTO`, `INSEGURO`, `NO_SOPORTADO`.
- `isSecureContext === false` rechaza con `INSEGURO`.
- Un punto con `esInteriorSinGPS: true` devuelve `SIN_GPS` **sin** encender el GPS.
- Primero se muestra un aviso y la ubicación solo se consulta cuando el usuario lo autoriza (Pre-Permiso).

### 3.6 `camera-helper.js`

Namespace `window.CameraHelper`:

| Función | Uso |
| --- | --- |
| `estaSoportada()` | Comprueba `navigator.mediaDevices.getUserMedia`. |
| `iniciarCamara(videoEl, modo)` | Abre el stream (`environment` o `user`) y lo asigna al `<video>`. |
| `detenerCamara()` | Detiene cada track y limpia `srcObject`. |
| `alternarCamara(videoEl)` | Alterna trasera ↔ frontal. |
| `capturarFoto(videoEl, opciones)` | Captura, comprime y devuelve la evidencia. |
| `procesarArchivo(file, opciones)` | Fallback cuando no hay cámara o se niega el permiso. |
| `blobADataURL(blob)` | Convierte la imagen a DataURL. |

Contrato de evidencia (`evidencia:capturada`):

```js
{ blob, dataUrl, ancho, alto, bytes, calidad }
```

- Compresión RN-06: ancho máximo **800 px** (alto proporcional) y JPEG con calidad **0.7**.
- El stream se libera inmediatamente al capturar, tanto en éxito como en error, y también en `pagehide`.
- Errores normalizados: `VIDEO_INVALIDO`, `INSEGURO`, `NO_SOPORTADO`, `PERMISO_DENEGADO`, `SIN_CAMARA`, `CAMARA_OCUPADA`, `RESTRICCION_INVALIDA`, `VIDEO_NO_LISTO`, `ARCHIVO_INVALIDO`, `CAPTURA_FALLIDA`.
- No consulta el DOM al cargar, no registra el Service Worker y no implementa la instalación de la PWA.

### 3.7 `sync-ui.js`

- Actualiza `#badge-red` con `navigator.onLine` y las clases `online` / `offline`.
- Pinta los mensajes del SW y emite `outbox:actualizado`.
- Registra Background Sync o cae al modo manual.
- Controla el Pre-Permiso y el panel de GPS (`#gps-*`).
- Controla el Pre-Permiso de cámara, la captura, el apagado, el cambio de cámara y el fallback de archivo (`#cam-*`).
- Cada `getElementById` se valida con `if (!elemento) return` para no romper la app si otra vista cambia el HTML.
- Expone `window.SyncUI` (`actualizarIndicadorRed`, `sincronizarAhora`, `mostrarAvisoGps`, `mostrarAvisoCamara`) para que I4 dispare los flujos sin reimplementarlos.

### 3.8 Mapeo a reglas de negocio

| Regla | Aporte de este módulo |
| --- | --- |
| RN-01 | `GeoHelper` entrega coordenadas y precisión; la validación de radio la hará I4 con Haversine. |
| RN-02 | `SIN_GPS`, `SIN_PUNTO` y `requierePlanB` habilitan el Plan B. |
| RN-05 | La cámara produce `dataUrl` comprimido y emite `evidencia:capturada`; I4 lo guardará en `evidenciaFotoBase64`. |
| RN-06 | Compresión a 800 px y JPEG 0.7 antes de guardar la evidencia. |

### 3.9 Cambios en archivos compartidos

| Archivo | Dueño | Cambio realizado | Motivo |
| --- | --- | --- | --- |
| `sw.js` | I1 | `importScripts("./js/db-helper.js")`, bloque de sincronización al final, `./js/geo-helper.js`, `./js/camera-helper.js` y `./js/sync-ui.js` en `APP_SHELL`, caché `v2 → v5` | Background Sync solo puede vivir en el Service Worker |
| `index.html` | I1 | Scripts de los tres módulos y contenedores con IDs `gps-`, `cam-`, `sync-` | Enlazar los módulos y su UI |
| `css/styles.css` | I1 | `#cam-preview` al final, bajo `/* Estilos propios de cada vista */` | Presentación de la evidencia |
| `js/app.js` | I1 | **Sin cambios** | `sync-ui.js` cubre la orquestación |
| `js/db-helper.js` | I2 | **Sin cambios** | Se consume su API real |

No se eliminaron funciones, IDs ni estilos de I1. Los bloques agregados a `sw.js` e `index.html` están delimitados con comentarios `Integrante 3: inicio/fin`.

### 3.10 Pendiente de integración con I4

<!-- Integrante 4: inicio — estado de la integración con I3 -->
Integrado por I4 (detalle en la [sección 4](#4-lógica-de-negocio-geocercas-y-supervisión-integrante-4)):

- [x] Haversine y `validarGeocerca` → `js/geocerca-helper.js` ([4.3](#43-motor-de-geocercas-haversine)).
- [x] `GeoHelper.obtenerUbicacionParaPunto(punto)` conectado al punto real de la vista → `js/punto-ui.js`.
- [x] RN-01, RN-02, RN-03, RN-04, RN-05 y RN-07 completas ([4.4](#44-reglas-de-negocio-rn-01-a-rn-07)).
- [x] `detail.dataUrl` de `evidencia:capturada` guardado en `evidenciaFotoBase64` → `js/ticket-ui.js`.
- [x] Navegación entre las cinco vistas (`js/app-ui.js`), punto actual (`js/punto-ui.js`) y tablero de supervisión (`js/tablero-ui.js`).

Pendiente del equipo:

- [ ] Prueba crítica de defensa completa (Modo Avión → cierre de la PWA → sincronización automática).
- [ ] Pruebas en Android e iOS físicos sobre GitHub Pages.
<!-- Integrante 4: fin — estado de la integración con I3 -->

## 4. Lógica de negocio, geocercas y supervisión (Integrante 4)

<!-- Integrante 4: inicio — documentación de la lógica de negocio -->

### 4.1 Módulos entregados

Cada módulo es un IIFE que publica un único namespace en `window`, consulta el DOM de forma null-safe (`if (!elemento) return`) y no usa `async/await`. Ninguno reimplementa IndexedDB, la cámara ni el GPS: consumen las APIs de I2 e I3 tal cual.

| Archivo | Namespace | Responsabilidad | Reglas |
| --- | --- | --- | --- |
| `js/geocerca-helper.js` | `GeocercaHelper` | Fórmula de Haversine, validación de radio y del código de zona. Síncrono puro: no toca DOM, IndexedDB ni SW. | RN-01, RN-02 |
| `js/app-ui.js` | `AppUI` | Descarga `data/*.json`, los guarda en IndexedDB y navega entre las 5 vistas. | — |
| `js/rondin-engine.js` | `RondinEngine` | Sesión del rondín, folios, timestamps, secuencia de la ruta y escritura en `outbox_rondines`. Pinta la sesión y la bandeja de salida. | RN-03, RN-07 |
| `js/punto-ui.js` | `PuntoUI` | Punto de control en pantalla: geocerca, Plan B, checklist y justificación de omisión. | RN-01 a RN-05 |
| `js/ticket-ui.js` | `TicketUI` | Orden de mantenimiento con evidencia fotográfica en `ordenes_mantenimiento`. | RN-05, RN-06 |
| `js/tablero-ui.js` | `TableroUI` | Cumplimiento por turno, tickets por prioridad y alertas críticas con Network First. | — |

Orden de carga en `index.html`: `db-helper` → `geo-helper` → `camera-helper` → **`geocerca-helper`** → `app` → `sync-ui` → **`app-ui`** → **`rondin-engine`** → **`punto-ui`** → **`ticket-ui`** → **`tablero-ui`**.

### 4.2 Flujo del rondín y eventos

1. **Inicio:** `AppUI` carga catálogos con `fetch()` (atendido por el SW con Cache First + TTL; si falla, desde IndexedDB) y llena los selectores. Al pulsar *Iniciar Rondín* emite `rondin:solicitado`.
2. **Sesión:** `RondinEngine` crea `SES-<timestamp>` y la persiste en `localStorage` (`checkin-aguila-sesion-v1`) para sobrevivir al cierre de la PWA. No permite iniciar otra sesión encima de una en curso.
3. **Punto:** `PuntoUI` abre el primer punto pendiente de la ruta (`abrirPunto` genera `RD-<timestamp>-<idPunto>` y `timestampInicio`).
4. **Validación:** geocerca GPS (RN-01) o Plan B por código de zona (RN-02), y checklist completo (RN-04).
5. **Cierre:** `cerrarPunto` agrega `timestampCierre` y escribe el `RegistroRondin` en `outbox_rondines` con estado `pendiente`.
6. **Hallazgo:** si hubo ítems en *Falla*, se abre la vista Ticket y el siguiente punto queda bloqueado hasta crear el ticket con foto (RN-05).
7. **Envío:** el Background Sync de I3 despacha ambos stores; el tablero refleja el cumplimiento.

| Evento | Emisor | Detalle | Consumidores |
| --- | --- | --- | --- |
| `catalogos:listos` | `AppUI` | `{rutas, puntos, inspectores}` | `RondinEngine`, `PuntoUI`, `TicketUI`, `TableroUI` |
| `vista:cambiada` | `AppUI` | `{vista}` | `RondinEngine`, `PuntoUI`, `TicketUI`, `TableroUI` |
| `rondin:solicitado` | `AppUI` | `{idRuta, idInspector, nombreRuta, nombreInspector}` | `RondinEngine` |
| `rondin:iniciado` | `RondinEngine` | `{sesion}` | `PuntoUI` |
| `rondin:punto-cerrado` | `RondinEngine` | `{registro}` | `RondinEngine`, `TableroUI` |
| `rondin:descartado` | `RondinEngine` | `{}` | `PuntoUI` |
| `rondin:actualizado` / `rondin:rechazado` | `RondinEngine` | `{sesion}` / `{error}` | — (diagnóstico) |
| `punto:registrado` | `PuntoUI` | `{registro}` | `TicketUI` |
| `punto:abierto` / `punto:geocerca` / `punto:omitido` | `PuntoUI` | `{punto, folioRondin}` / `{resultado}` / `{registro}` | — (diagnóstico) |
| `ticket:creado` | `TicketUI` | `{ticket}` | `PuntoUI`, `TableroUI` |
| `evidencia:capturada` | `SyncUI` (I3) | `{blob, dataUrl, ancho, alto, bytes, calidad}` | `TicketUI` |
| `outbox:actualizado` | `SyncUI` (I3) | mensaje del SW | `RondinEngine`, `TicketUI`, `TableroUI` |

### 4.3 Motor de geocercas (Haversine)

La distancia entre el dispositivo y el punto de control se calcula sobre la esfera terrestre (`R = 6 371 000 m`), con latitudes φ y longitudes λ en radianes:

```text
a = sin²(Δφ / 2) + cos(φ1) · cos(φ2) · sin²(Δλ / 2)
c = 2 · atan2(√a, √(1 − a))
d = R · c
```

```js
GeocercaHelper.haversine(18.849279, -99.201392, 18.849519, -99.201304); // ≈ 28.2 m  (P-01 → P-02)
GeocercaHelper.haversine(18.849279, -99.201392, 18.851019, -99.201304); // ≈ 193.7 m (P-01 → P-03)
```

Con el radio de 50 m del catálogo, el primer caso queda **dentro** de la geocerca y el segundo **143.7 m fuera**. Se usa Haversine y no la distancia euclidiana porque los grados de longitud se acortan con la latitud; a escala de un campus el error es pequeño, pero Haversine es exacto para cualquier distancia y cuesta lo mismo.

La calidad de la señal reutiliza los umbrales de `GeoHelper.evaluarCalidadSenal` (I3):

| `coords.accuracy` | Calidad | Efecto en la geocerca |
| --- | --- | --- |
| ≤ 40 m | `valida` | Se compara contra el radio; si está fuera, **bloquea** (RN-01). |
| 41–100 m | `baja` | Nunca bloquea: registra con advertencia de la distancia calculada. |
| > 100 m, `TIMEOUT` o sin coordenadas | `invalida` | Activa el Plan B (RN-02). |

`validarGeocerca(punto, ubicacion)` devuelve siempre el mismo objeto (`ok`, `codigo`, `mensaje`, `requierePlanB`, `bloqueado`, `distanciaMetros`, `radioMetros`, `excedidoMetros`, `precisionMetros`, `calidad`, `metodoValidacion`, `advertencia`):

| `codigo` | Cuándo | Resultado |
| --- | --- | --- |
| `OK` | Dentro del radio, o precisión baja (con `advertencia`) | `ok: true`, `metodoValidacion: "gps_geocerca"` |
| `FUERA_DE_RADIO` | Precisión válida y distancia > radio | `bloqueado: true`, indica los metros excedidos |
| `PRECISION_INVALIDA` | Precisión > 100 m | `requierePlanB: true` |
| `SIN_UBICACION` | Coordenadas ausentes o no numéricas | `requierePlanB: true` |
| `SIN_GPS` | Punto con `esInteriorSinGPS: true` | `requierePlanB: true`, sin encender el GPS |
| `SIN_PUNTO` | No hay punto seleccionado | `requierePlanB: true` |

`validarCodigoInterior(punto, codigo)` resuelve el Plan B comparando contra `codigoZona` sin distinguir mayúsculas y recortando espacios: `OK` (`metodoValidacion: "codigo_interior"`), `CODIGO_VACIO`, `CODIGO_INCORRECTO`, `SIN_CODIGO` o `SIN_PUNTO`. Si el catálogo no trae `radioGeocercaMetros`, se usa 50 m.

### 4.4 Reglas de negocio RN-01 a RN-07

| Regla | Comportamiento implementado | Dónde |
| --- | --- | --- |
| **RN-01** Proximidad por geocerca | Se bloquea el registro **solo** si la precisión es válida (≤ 40 m) **y** la distancia supera `radioGeocercaMetros`; el mensaje indica cuántos metros faltan. Con precisión 41–100 m no se bloquea, pero se muestra la advertencia. | `geocerca-helper.js`, `punto-ui.js` |
| **RN-02** Plan B en interiores | Los puntos `esInteriorSinGPS: true` abren directamente el Plan B **sin encender el GPS**. En exteriores, el Plan B aparece ante `TIMEOUT`, permiso denegado o precisión > 100 m. Se exige capturar el `codigoZona` rotulado en el muro. | `geocerca-helper.js`, `punto-ui.js` |
| **RN-03** Secuencia de la ruta | Un punto solo se abre si todos los anteriores están registrados u omitidos. Omitir exige motivo (*Acceso bloqueado / Área restringida*, *Condiciones de seguridad*, *Punto inaccesible temporalmente*) y detalle opcional; se guarda con `omitido: true` y `justificacion`. Errores: `SECUENCIA`, `PUNTO_YA_REGISTRADO`, `PUNTO_YA_OMITIDO`, `PUNTO_DESCONOCIDO`. El avance se deriva de IndexedDB, no de memoria. | `rondin-engine.js`, `punto-ui.js` |
| **RN-04** Checklist obligatorio | Cada ítem tiene tres opciones (`ok`, `falla`, `no-aplica`); *Registrar punto* permanece deshabilitado hasta responderlos todos y tener la geocerca validada. | `punto-ui.js` |
| **RN-05** Ticket y foto ante hallazgos | Un punto con al menos una *Falla* abre la vista Ticket y **bloquea el siguiente punto** hasta crear el ticket. Se crea 1 ticket por punto registrado (enlazado por `folioRondinOrigen`), con las fallas agrupadas en `descripcionFalla`, prioridad `baja` / `media` (por defecto) / `critica` y **foto obligatoria** antes de habilitar *Crear ticket*. Una doble verificación contra IndexedDB evita duplicados (`TICKET_YA_EXISTE`). | `ticket-ui.js`, `punto-ui.js` |
| **RN-06** Compresión de evidencias | La foto (cámara o archivo) se redimensiona en un `<canvas>` a máx. **800 px** de ancho y JPEG **0.7** (`camera-helper.js`, I3). I4 guarda ese `dataUrl` en `evidenciaFotoBase64` junto con sus metadatos; el `Blob` no se persiste. | `camera-helper.js` (I3), `ticket-ui.js` |
| **RN-07** Integridad e inmutabilidad | `timestampInicio`, `timestampCierre` y `timestampCreacion` salen de `Date.now()` al abrir, cerrar o crear; no hay campos editables. I2 no expone API para modificar contenido y rechaza cambiar el estado de un registro `sincronizado`. Cerrar dos veces el mismo punto es idempotente (no duplica el folio). | `rondin-engine.js`, `ticket-ui.js`, `db-helper.js` (I2) |

### 4.5 Registros que escribe I4

`RegistroRondin` en `outbox_rondines`:

```js
{
  folioRondin: "RD-<timestamp>-P-01", idSesionRondin: "SES-<timestamp>",
  idRuta, idPunto, idInspector,
  timestampInicio, timestampCierre,                  // RN-07
  coordenadas: { latitud, longitud, precisionMetros, timestamp } | null,
  metodoValidacion: "gps_geocerca" | "codigo_interior" | null,
  respuestasChecklist: ["ok", "falla", "no-aplica"], // por índice de checklistItems
  omitido: false, justificacion: "",                 // RN-03
  estado: "pendiente", fechaCreacion                 // asignados por db-helper (I2)
}
```

`TicketMantenimiento` en `ordenes_mantenimiento`:

```js
{
  folioTicket: "TK-<timestamp>-P-04", folioRondinOrigen: "RD-…-P-04",
  idSesionRondin, idRuta, idPunto, idInspector,
  prioridad: "baja" | "media" | "critica",
  descripcionFalla: "Cuarto de Máquinas (Sótano) (ZN-CM-04) · 1 falla(s): Ventilación operando · Obs: …",
  fallas: ["Ventilación operando"],
  evidenciaFotoBase64: "data:image/jpeg;base64,…",   // RN-06
  evidenciaMeta: { ancho, alto, bytes, calidad },
  estatusAtencion: "abierto", timestampCreacion,
  estado: "pendiente", fechaCreacion                 // asignados por db-helper (I2)
}
```

El `estatusSync` del planteamiento corresponde al campo `estado` de I2 (`pendiente` → `sincronizado`), que es el que lee el Background Sync de I3.

### 4.6 Tablero de supervisión

Métricas calculadas por `TableroUI.calcularTablero(datos, periodo, ahora)` (función pura) para el periodo *Hoy* o *Todo el historial local*:

| Indicador | Cálculo |
| --- | --- |
| Cumplimiento | Puntos registrados ÷ puntos esperados de todas las sesiones del periodo. |
| Por turno | Agrupa las rutas por `turno` (matutino, vespertino, nocturno); cada `idSesionRondin` es una ejecución con registrados, omitidos y pendientes. La sesión en curso cuenta aunque aún no tenga registros. |
| Fallas | Total de respuestas `falla` en los checklists. |
| Tickets | Abiertos y conteo por prioridad; las 5 alertas `critica` más recientes. |
| Pendientes de sync | Rondines + tickets con `estado: "pendiente"`. |

Las cifras salen siempre de IndexedDB, por lo que el tablero funciona en Modo Avión. Al abrir la vista o pulsar *Actualizar*, además se consulta la API simulada (`jsonplaceholder.typicode.com`) a través de `networkFirstEvolucionado()` del SW, y el tablero informa el origen de la respuesta:

| Fuente | Cómo se detecta |
| --- | --- |
| **Red** | Respuesta 200 con `x-sw-timestamp` reciente (≤ 5 s). |
| **Caché** | Sin red, el SW devolvió la copia de `checkin-aguila-dynamic-v1`; su `x-sw-timestamp` indica la antigüedad. |
| **Local** | El SW respondió `{error: true}` (sin red ni copia vigente) o `fetch()` rechazó sin SW: solo IndexedDB. |

Los eventos locales (`rondin:punto-cerrado`, `ticket:creado`, `outbox:actualizado`) solo repintan si el tablero está a la vista y no repiten la consulta a la red.

### 4.7 Estrategia de caché (bloques de I4 en `sw.js`)

| Recurso | Estrategia | Aporte de I4 |
| --- | --- | --- |
| App Shell | Cache First, `checkin-aguila-static-v11` | Los 6 módulos de I4 en `APP_SHELL`; la versión sube en el mismo commit que enlaza cada script. |
| `data/rutas.json`, `puntos.json`, `inspectores.json` | Cache First con TTL 24 h (`x-sw-timestamp`) | Se precachean en `APP_SHELL` para que el **primer** arranque funcione en Modo Avión; `AppUI` además los guarda en `rutas_control` y `checklists_zona` como respaldo. |
| API simulada (tablero) | Network First, caché dinámica FIFO de 30 y TTL | `TableroUI` la consume y cae a IndexedDB si no hay red ni copia vigente. |
| `/favicon.ico` | Respuesta con `icons/icon-192.png` precacheado | El repositorio no trae `.ico`; evita el 404 en DevTools. |
| Resto de peticiones | Cache First → red → `404` vacío | Sin red y sin copia se responde `new Response(null, {status: 404})` en lugar de rechazar la promesa (sin `Uncaught (in promise)`). |

### 4.8 Cambios en archivos compartidos

| Archivo | Dueño | Cambio de I4 |
| --- | --- | --- |
| `index.html` | I1 | Navegación de 5 vistas y contenido de `vista-inicio`, `vista-punto`, `vista-ticket`, `vista-outbox` y `vista-tablero`; scripts de los 6 módulos. |
| `sw.js` | I1 | Módulos y catálogos en `APP_SHELL` (`v5 → v11`), favicon y tolerancia 404. |
| `css/styles.css` | I1 | Navegación, bandeja de salida, punto de control, ticket y tablero. |
| `README.md` | Equipo | Estructura del proyecto, estado de la integración (3.10) y esta sección. |
| `js/app.js`, `js/db-helper.js`, `js/geo-helper.js`, `js/camera-helper.js`, `js/sync-ui.js`, `manifest.json`, `data/*` | I1–I3 | **Sin cambios.** |

Todos los bloques agregados están delimitados con `Integrante 4: inicio / fin` (`<!-- -->` en HTML, `/* */` en CSS y `//` en JS).

### 4.9 Datos para la demostración

| Punto | Nombre | Código de zona (Plan B) | Tipo |
| --- | --- | --- | --- |
| P-01 | Acceso Principal | `ZN-ACC-01` | Exterior, radio 50 m |
| P-02 | Fachada Edificio A | `ZN-EDA-02` | Exterior, radio 50 m |
| P-03 | Estacionamiento Norte | `ZN-EST-03` | Exterior, radio 50 m |
| P-04 | Cuarto de Máquinas (Sótano) | `ZN-CM-04` | Interior sin GPS |

Rutas: **R-01** matutino (P-01 → P-04, tolerancia 15 min) y **R-02** nocturno (P-03 → P-04, tolerancia 20 min).

Recorrido sugerido: R-01 → P-01 por GPS (o Plan B), P-02 con *No pude acceder* (RN-03), P-03 con una *Falla* → ticket con foto y prioridad crítica (RN-05/06), P-04 por código de zona (RN-02) → Outbox → Tablero. Entre pruebas: DevTools → Application → desregistrar el Service Worker y borrar las cachés.

<!-- Integrante 4: fin — documentación de la lógica de negocio -->
