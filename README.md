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
| App Shell (HTML, CSS, JS, íconos)                             | Cache First                | `checkin-aguila-static-v1`  | Versión del nombre de la caché  |
| Catálogos de `data/` (rutas, puntos, checklists, inspectores) | Cache First con TTL        | `checkin-aguila-static-v1`  | Cabecera `x-sw-timestamp`, 24 h |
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

## 2. Persistencia: IndexedDB y patrón Outbox

_Pendiente: object stores, estados y wrapper promisificado._

## 3. Sincronización en segundo plano y hardware

_Pendiente: Background Sync, `postMessage`, fallback `online`, `geo-helper.js` y `camera-helper.js`._

## 4. Lógica de negocio y geocercas

_Pendiente: fórmula de Haversine, reglas RN-01 a RN-07 y panel de supervisión._
