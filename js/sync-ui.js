/*
 * sync-ui.js
 * Orquestación de UI de red, sincronización, GPS y cámara para CheckIn Águila.
 * Integrante 3: se carga después de app.js para no modificar el módulo de I1.
 *
 * Responsabilidades:
 * - Indicador de red (#badge-red).
 * - Mensajes del Service Worker (#sync-estado, #sync-pendientes, #sync-badge).
 * - Registro de Background Sync o fallback manual (Safari/iOS).
 * - Pre-Permiso y panel de GPS.
 * - Pre-Permiso, captura y fallback de archivo de la cámara.
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías y sin async/await.
 * - No registra el Service Worker ni reimplementa IndexedDB.
 * - Toda consulta al DOM es null-safe.
 */

(function (global) {
  "use strict";

  var SYNC_TAG = "sync-outbox";
  var ANCHO_MAX_EVIDENCIA = 800;
  var CALIDAD_EVIDENCIA = 0.7;

  function porId(id) {
    return document.getElementById(id);
  }

  function mostrar(elemento, visible) {
    if (!elemento) return;
    elemento.hidden = !visible;
  }

  function fijarTexto(elemento, texto) {
    if (!elemento) return;
    elemento.textContent = texto;
  }

  // ---------------------------------------------------------------- Red

  function actualizarIndicadorRed() {
    var badge = porId("badge-red");
    if (!badge) return;

    var enLinea = navigator.onLine;
    badge.textContent = enLinea ? "En Línea" : "Sin Conexión";
    badge.classList.toggle("online", enLinea);
    badge.classList.toggle("offline", !enLinea);
  }

  // ------------------------------------------------------ Sincronización

  function pintarPendientes(cantidad) {
    var total = typeof cantidad === "number" ? cantidad : null;
    var texto = porId("sync-pendientes");
    var badge = porId("sync-badge");

    if (texto) {
      if (total === null) {
        texto.textContent = "";
      } else if (total === 0) {
        texto.textContent = "Sin registros pendientes.";
      } else {
        texto.textContent = total + " registro(s) pendiente(s) de envío.";
      }
    }

    if (badge) {
      badge.textContent = total === 0 ? "Al día" : "Pendiente";
      badge.classList.toggle("sincronizado", total === 0);
      badge.classList.toggle("pendiente", total !== 0);
    }
  }

  function pintarEstadoSync(texto, tipo) {
    var estado = porId("sync-estado");
    var badge = porId("sync-badge");

    fijarTexto(estado, texto);

    if (!badge) return;

    if (tipo === "sincronizado") {
      badge.textContent = "Al día";
      badge.classList.add("sincronizado");
      badge.classList.remove("pendiente");
    } else if (tipo === "error") {
      badge.textContent = "Error";
      badge.classList.add("pendiente");
      badge.classList.remove("sincronizado");
    }
  }

  function emitirOutboxActualizado(datos) {
    global.dispatchEvent(new CustomEvent("outbox:actualizado", { detail: datos }));
  }

  function manejarMensajeSW(evento) {
    var datos = evento.data || {};

    switch (datos.tipo) {
      case "SYNC_INICIADO":
        pintarEstadoSync("Sincronizando registros pendientes…", "pendiente");
        break;

      case "SYNC_COMPLETADO":
        pintarEstadoSync("Sincronización completada.", "sincronizado");
        pintarPendientes(datos.pendientes);
        emitirOutboxActualizado(datos);
        break;

      case "SYNC_ERROR":
        pintarEstadoSync(
          "No se pudo completar la sincronización: " +
            (datos.mensaje || "error de red") +
            ". Se reintentará automáticamente.",
          "error",
        );
        pintarPendientes(datos.pendientes);
        emitirOutboxActualizado(datos);
        break;

      case "SYNC_ESTADO":
        pintarPendientes(datos.pendientes);
        emitirOutboxActualizado(datos);
        break;

      default:
        break;
    }
  }

  function registrarSyncEnSegundoPlano() {
    if (!("serviceWorker" in navigator) || !("SyncManager" in global)) {
      return Promise.resolve(false);
    }

    return navigator.serviceWorker.ready
      .then(function (registro) {
        if (!registro.sync || typeof registro.sync.register !== "function") {
          return false;
        }
        return registro.sync.register(SYNC_TAG).then(function () {
          return true;
        });
      })
      .catch(function () {
        return false;
      });
  }

  function solicitarSyncManual() {
    if (!("serviceWorker" in navigator)) {
      return Promise.resolve(false);
    }

    return navigator.serviceWorker.ready
      .then(function (registro) {
        var activo = registro.active || registro.waiting;
        if (!activo) return false;
        activo.postMessage({ tipo: "SOLICITAR_SYNC" });
        return true;
      })
      .catch(function () {
        return false;
      });
  }

  function sincronizarAhora() {
    actualizarIndicadorRed();

    if (!navigator.onLine) {
      pintarEstadoSync(
        "Sin conexión. Los registros se enviarán cuando vuelvas a estar en línea.",
        "error",
      );
      return Promise.resolve(false);
    }

    pintarEstadoSync("Solicitando sincronización…", "pendiente");

    if ("SyncManager" in global) {
      return registrarSyncEnSegundoPlano().then(function (registrado) {
        if (registrado) return true;
        return solicitarSyncManual();
      });
    }

    return solicitarSyncManual();
  }

  function consultarEstadoInicial() {
    if (!("serviceWorker" in navigator)) return;

    navigator.serviceWorker.ready
      .then(function (registro) {
        var activo = registro.active || registro.waiting;
        if (activo) {
          activo.postMessage({ tipo: "CONSULTAR_ESTADO" });
        }
      })
      .catch(function () {
        /* Sin SW activo no hay nada que consultar. */
      });
  }

  // ---------------------------------------------------------------- GPS

  function pintarMensajeGps(texto) {
    fijarTexto(porId("gps-estado"), texto);
  }

  function mostrarAvisoGps() {
    mostrar(porId("gps-aviso-permiso"), true);
    mostrar(porId("btn-gps-cancelar"), true);
    mostrar(porId("gps-panel"), false);
    pintarMensajeGps("La ubicación solo se consulta cuando tú lo autorizas.");
  }

  function cancelarGps() {
    mostrar(porId("gps-aviso-permiso"), false);
    mostrar(porId("btn-gps-cancelar"), false);
    mostrar(porId("gps-panel"), false);
    pintarMensajeGps("");
  }

  function confirmarGps() {
    var panel = porId("gps-panel");
    var resultado = porId("gps-resultado");
    var badge = porId("gps-badge");

    mostrar(porId("gps-aviso-permiso"), false);
    mostrar(porId("btn-gps-cancelar"), false);
    mostrar(panel, true);
    mostrar(badge, false);
    fijarTexto(resultado, "");

    if (!global.GeoHelper) {
      pintarMensajeGps("El módulo de geolocalización no está disponible.");
      return;
    }

    pintarMensajeGps("Solicitando ubicación al dispositivo…");

    global.GeoHelper.obtenerUbicacionActual()
      .then(function (ubicacion) {
        var calidad = global.GeoHelper.evaluarCalidadSenal(ubicacion.precisionMetros);

        if (calidad === "valida") {
          pintarMensajeGps("Ubicación válida (precisión suficiente).");
        } else if (calidad === "baja") {
          pintarMensajeGps("Precisión baja. Puedes continuar, pero verifica el punto.");
        } else {
          pintarMensajeGps("Precisión insuficiente. Se requiere el Plan B.");
        }

        fijarTexto(
          resultado,
          "Lat " +
            ubicacion.latitud.toFixed(5) +
            " · Lng " +
            ubicacion.longitud.toFixed(5) +
            " · ±" +
            ubicacion.precisionMetros +
            " m",
        );

        if (badge) {
          badge.hidden = calidad !== "invalida";
        }
      })
      .catch(function (error) {
        var mensaje =
          (error && (error.mensaje || error.message)) ||
          "No fue posible obtener la ubicación.";
        pintarMensajeGps(mensaje + " Puedes usar el Plan B.");
        if (badge) {
          badge.hidden = false;
        }
      });
  }

  // ------------------------------------------------------------- Cámara

  function pintarMensajeCamara(texto) {
    fijarTexto(porId("cam-mensaje"), texto);
  }

  function reiniciarControlesCamara() {
    var video = porId("visor-camara");
    mostrar(porId("btn-cam-preparar"), true);
    mostrar(porId("btn-cam-capturar"), false);
    mostrar(porId("btn-cam-apagar"), false);
    mostrar(porId("btn-cam-alternar"), false);
    mostrar(video, false);
  }

  function mostrarAvisoCamara() {
    mostrar(porId("cam-aviso-permiso"), true);
    mostrar(porId("btn-cam-cancelar"), true);
    mostrar(porId("btn-cam-preparar"), false);
    pintarMensajeCamara("La cámara está apagada. Confirma el permiso para activarla.");
  }

  function cancelarCamara() {
    mostrar(porId("cam-aviso-permiso"), false);
    mostrar(porId("btn-cam-cancelar"), false);
    reiniciarControlesCamara();

    if (global.CameraHelper) {
      global.CameraHelper.detenerCamara();
    }

    pintarMensajeCamara("Acceso a cámara cancelado. La cámara permanece apagada.");
  }

  function confirmarCamara() {
    var video = porId("visor-camara");

    mostrar(porId("cam-aviso-permiso"), false);
    mostrar(porId("btn-cam-cancelar"), false);

    if (!global.CameraHelper) {
      reiniciarControlesCamara();
      pintarMensajeCamara("El módulo de cámara no está disponible.");
      return;
    }

    pintarMensajeCamara("Solicitando acceso a la cámara…");

    global.CameraHelper.iniciarCamara(video)
      .then(function () {
        mostrar(video, true);
        mostrar(porId("cam-preview"), false);
        mostrar(porId("btn-cam-preparar"), false);
        mostrar(porId("btn-cam-capturar"), true);
        mostrar(porId("btn-cam-apagar"), true);
        mostrar(porId("btn-cam-alternar"), true);
        pintarMensajeCamara("Cámara activa. Enfoca el hallazgo y toma la foto.");
      })
      .catch(function (error) {
        reiniciarControlesCamara();
        pintarMensajeCamara(
          (error && error.mensaje) || "No fue posible activar la cámara.",
        );
      });
  }

  function apagarCamara() {
    if (global.CameraHelper) {
      global.CameraHelper.detenerCamara();
    }
    reiniciarControlesCamara();
    pintarMensajeCamara("Cámara apagada. La evidencia capturada se conserva.");
  }

  function alternarCamara() {
    var video = porId("visor-camara");

    if (!global.CameraHelper) return;

    pintarMensajeCamara("Cambiando de cámara…");

    global.CameraHelper.alternarCamara(video)
      .then(function () {
        pintarMensajeCamara("Cámara activa. Enfoca el hallazgo y toma la foto.");
      })
      .catch(function (error) {
        pintarMensajeCamara(
          (error && error.mensaje) || "No fue posible cambiar de cámara.",
        );
      });
  }

  function presentarEvidencia(evidencia) {
    var preview = porId("cam-preview");

    if (preview) {
      preview.src = evidencia.dataUrl;
      preview.hidden = false;
    }

    reiniciarControlesCamara();

    pintarMensajeCamara(
      "Evidencia lista: " +
        evidencia.ancho +
        "×" +
        evidencia.alto +
        " px · " +
        Math.round(evidencia.bytes / 1024) +
        " KB.",
    );

    global.dispatchEvent(new CustomEvent("evidencia:capturada", { detail: evidencia }));
  }

  function capturarEvidencia() {
    var video = porId("visor-camara");

    if (!global.CameraHelper) return;

    pintarMensajeCamara("Capturando y comprimiendo la imagen…");

    global.CameraHelper.capturarFoto(video, {
      anchoMax: ANCHO_MAX_EVIDENCIA,
      calidad: CALIDAD_EVIDENCIA,
    })
      .then(presentarEvidencia)
      .catch(function (error) {
        reiniciarControlesCamara();
        pintarMensajeCamara(
          (error && error.mensaje) || "No fue posible capturar la foto.",
        );
      });
  }

  function seleccionarArchivo() {
    var input = porId("cam-archivo");
    if (input) {
      input.click();
    }
  }

  function procesarArchivoSeleccionado(evento) {
    var input = evento.target;
    var archivo = input.files && input.files[0];

    if (!archivo) return;
    if (!global.CameraHelper) return;

    if (global.CameraHelper.detenerCamara) {
      global.CameraHelper.detenerCamara();
    }

    pintarMensajeCamara("Procesando la imagen seleccionada…");

    global.CameraHelper.procesarArchivo(archivo, {
      anchoMax: ANCHO_MAX_EVIDENCIA,
      calidad: CALIDAD_EVIDENCIA,
    })
      .then(presentarEvidencia)
      .catch(function (error) {
        reiniciarControlesCamara();
        pintarMensajeCamara(
          (error && error.mensaje) || "No fue posible procesar la imagen.",
        );
      })
      .then(function () {
        input.value = "";
      });
  }

  // -------------------------------------------------------------- Wiring

  function enlazar(id, manejador) {
    var elemento = porId(id);
    if (!elemento) return;
    elemento.addEventListener("click", manejador);
  }

  function programarSincronizacion() {
    if (!navigator.onLine) return;
    sincronizarAhora();
  }

  function iniciar() {
    actualizarIndicadorRed();
    consultarEstadoInicial();

    global.addEventListener("online", actualizarIndicadorRed);
    global.addEventListener("offline", actualizarIndicadorRed);

    // Fallback controlado para Safari/iOS y para cuando el evento sync tarda.
    global.addEventListener("online", programarSincronizacion);
    global.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") {
        programarSincronizacion();
      }
    });
    global.addEventListener("load", programarSincronizacion);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", manejarMensajeSW);
    }

    enlazar("btn-sincronizar-ahora", function () {
      sincronizarAhora();
    });

    enlazar("btn-gps-permitir", confirmarGps);
    enlazar("btn-gps-cancelar", cancelarGps);

    enlazar("btn-cam-preparar", mostrarAvisoCamara);
    enlazar("btn-cam-confirmar", confirmarCamara);
    enlazar("btn-cam-cancelar", cancelarCamara);
    enlazar("btn-cam-capturar", capturarEvidencia);
    enlazar("btn-cam-apagar", apagarCamara);
    enlazar("btn-cam-alternar", alternarCamara);
    enlazar("btn-cam-archivo", seleccionarArchivo);

    var inputArchivo = porId("cam-archivo");
    if (inputArchivo) {
      inputArchivo.addEventListener("change", procesarArchivoSeleccionado);
    }
  }

  // API mínima para que I4 pueda disparar flujos sin reimplementarlos.
  global.SyncUI = {
    actualizarIndicadorRed: actualizarIndicadorRed,
    sincronizarAhora: sincronizarAhora,
    mostrarAvisoGps: mostrarAvisoGps,
    mostrarAvisoCamara: mostrarAvisoCamara,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})(window);
