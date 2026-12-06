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
│   ├── app.js           UI, eventos, registro del SW e instalación
│   ├── db-helper.js     Persistencia en IndexedDB
│   ├── geo-helper.js    Geolocalización
│   └── camera-helper.js Cámara y evidencia fotográfica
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

- Haversine y `validarGeocerca`.
- Conexión de `GeoHelper.obtenerUbicacionParaPunto(punto)` con el punto real de la vista.
- RN-01, RN-02, RN-03, RN-04, RN-05 y RN-07 completas.
- Guardado de `detail.dataUrl` en `evidenciaFotoBase64` al escuchar `evidencia:capturada`.
- Navegación entre las cinco vistas, `puntoActual` y tablero de supervisión.
- Pruebas de integración 9–13 y prueba crítica de defensa.
- Pruebas en Android e iOS físicos sobre GitHub Pages.

## 4. Lógica de negocio y geocercas

_Pendiente: fórmula de Haversine, reglas RN-01 a RN-07 y panel de supervisión._
