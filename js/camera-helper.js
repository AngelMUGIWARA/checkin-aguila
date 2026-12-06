/*
 * camera-helper.js
 * Módulo reutilizable de cámara y evidencia fotográfica para CheckIn Águila.
 * Integrante 3: captura, compresión RN-06 y liberación inmediata del stream.
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías.
 * - Sin async/await: toda la asincronía usa new Promise() y .then()/.catch().
 * - No consulta el DOM al cargar ni registra el Service Worker.
 * - No implementa la instalación de la PWA ni el formulario de tickets.
 */

(function (global) {
  "use strict";

  var ANCHO_MAX_POR_DEFECTO = 800;
  var CALIDAD_POR_DEFECTO = 0.7;
  var MODO_POR_DEFECTO = "environment";

  var streamActual = null;
  var videoActual = null;
  var modoCamaraActual = MODO_POR_DEFECTO;

  function crearErrorCamara(codigo, mensaje) {
    var error = new Error(mensaje);
    error.codigo = codigo;
    error.mensaje = mensaje;
    return error;
  }

  function normalizarErrorCamara(error) {
    var nombre = error && error.name;

    switch (nombre) {
      case "NotAllowedError":
      case "SecurityError":
        return crearErrorCamara(
          "PERMISO_DENEGADO",
          "Permiso de cámara denegado. Habilítalo en los ajustes del navegador o usa una foto desde archivo.",
        );
      case "NotFoundError":
      case "DevicesNotFoundError":
        return crearErrorCamara(
          "SIN_CAMARA",
          "No se detectó una cámara en este dispositivo. Puedes usar una foto desde archivo.",
        );
      case "NotReadableError":
      case "TrackStartError":
        return crearErrorCamara(
          "CAMARA_OCUPADA",
          "La cámara está siendo usada por otra aplicación. Ciérrala e inténtalo de nuevo.",
        );
      case "OverconstrainedError":
        return crearErrorCamara(
          "RESTRICCION_INVALIDA",
          "La cámara solicitada no está disponible en este dispositivo.",
        );
      default:
        return crearErrorCamara(
          "ERROR_DESCONOCIDO",
          "Ocurrió un error inesperado al acceder a la cámara.",
        );
    }
  }

  function estaSoportada() {
    return !!(
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === "function"
    );
  }

  function detenerCamara() {
    if (streamActual) {
      streamActual.getTracks().forEach(function (track) {
        track.stop();
      });
      streamActual = null;
    }

    if (videoActual) {
      videoActual.srcObject = null;
    }
  }

  function iniciarCamara(videoEl, modo) {
    return new Promise(function (resolve, reject) {
      if (!videoEl || typeof videoEl !== "object") {
        reject(crearErrorCamara("VIDEO_INVALIDO", "No se recibió un elemento de video válido."));
        return;
      }

      if (global.isSecureContext === false) {
        reject(
          crearErrorCamara(
            "INSEGURO",
            "La cámara requiere HTTPS o localhost. Abre la app en un contexto seguro.",
          ),
        );
        return;
      }

      if (!estaSoportada()) {
        reject(
          crearErrorCamara(
            "NO_SOPORTADO",
            "Este navegador no permite acceder a la cámara.",
          ),
        );
        return;
      }

      detenerCamara();

      var modoSolicitado = modo === "user" || modo === "environment" ? modo : modoCamaraActual;
      modoCamaraActual = modoSolicitado;
      videoActual = videoEl;

      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: modoSolicitado }, audio: false })
        .then(function (stream) {
          streamActual = stream;
          videoEl.srcObject = stream;

          if (typeof videoEl.play === "function") {
            videoEl.play().catch(function () {
              /* La vista previa se puede reanudar manualmente; no es un error fatal. */
            });
          }

          resolve(stream);
        })
        .catch(function (error) {
          reject(normalizarErrorCamara(error));
        });
    });
  }

  function alternarCamara(videoEl) {
    modoCamaraActual = modoCamaraActual === "environment" ? "user" : "environment";
    return iniciarCamara(videoEl, modoCamaraActual);
  }

  function calcularDimensiones(anchoOriginal, altoOriginal, anchoMax) {
    var limite = anchoMax > 0 ? anchoMax : ANCHO_MAX_POR_DEFECTO;
    var escala = Math.min(1, limite / anchoOriginal);

    return {
      ancho: Math.max(1, Math.round(anchoOriginal * escala)),
      alto: Math.max(1, Math.round(altoOriginal * escala)),
    };
  }

  function comprimirCanvas(canvas, calidad) {
    return new Promise(function (resolve, reject) {
      if (typeof canvas.toBlob !== "function") {
        reject(crearErrorCamara("NO_SOPORTADO", "Este navegador no permite comprimir imágenes."));
        return;
      }

      canvas.toBlob(
        function (blob) {
          if (!blob) {
            reject(crearErrorCamara("CAPTURA_FALLIDA", "No fue posible generar la imagen comprimida."));
            return;
          }
          resolve(blob);
        },
        "image/jpeg",
        calidad,
      );
    });
  }

  function construirEvidencia(blob, ancho, alto, calidad) {
    return blobADataURL(blob).then(function (dataUrl) {
      return {
        blob: blob,
        dataUrl: dataUrl,
        ancho: ancho,
        alto: alto,
        bytes: blob.size,
        calidad: calidad,
      };
    });
  }

  function capturarFoto(videoEl, opciones) {
    var config = opciones || {};
    var anchoMax = config.anchoMax || ANCHO_MAX_POR_DEFECTO;
    var calidad = typeof config.calidad === "number" ? config.calidad : CALIDAD_POR_DEFECTO;

    return new Promise(function (resolve, reject) {
      if (!videoEl || typeof videoEl !== "object") {
        reject(crearErrorCamara("VIDEO_INVALIDO", "No se recibió un elemento de video válido."));
        return;
      }

      var anchoOriginal = videoEl.videoWidth;
      var altoOriginal = videoEl.videoHeight;

      if (!anchoOriginal || anchoOriginal <= 0 || !altoOriginal || altoOriginal <= 0) {
        detenerCamara();
        reject(
          crearErrorCamara(
            "VIDEO_NO_LISTO",
            "La cámara aún no está lista. Espera un momento e inténtalo de nuevo.",
          ),
        );
        return;
      }

      var dimensiones = calcularDimensiones(anchoOriginal, altoOriginal, anchoMax);
      var canvas = document.createElement("canvas");
      canvas.width = dimensiones.ancho;
      canvas.height = dimensiones.alto;

      var contexto = canvas.getContext("2d");
      contexto.drawImage(videoEl, 0, 0, dimensiones.ancho, dimensiones.alto);

      comprimirCanvas(canvas, calidad)
        .then(function (blob) {
          return construirEvidencia(blob, dimensiones.ancho, dimensiones.alto, calidad);
        })
        .then(function (evidencia) {
          detenerCamara();
          resolve(evidencia);
        })
        .catch(function (error) {
          detenerCamara();
          reject(error && error.codigo ? error : normalizarErrorCamara(error));
        });
    });
  }

  function procesarArchivo(file, opciones) {
    var config = opciones || {};
    var anchoMax = config.anchoMax || ANCHO_MAX_POR_DEFECTO;
    var calidad = typeof config.calidad === "number" ? config.calidad : CALIDAD_POR_DEFECTO;

    return new Promise(function (resolve, reject) {
      if (!file || typeof file.type !== "string" || file.type.indexOf("image/") !== 0) {
        reject(
          crearErrorCamara(
            "ARCHIVO_INVALIDO",
            "Selecciona un archivo de imagen válido (JPG, PNG, etc.).",
          ),
        );
        return;
      }

      var urlTemporal = URL.createObjectURL(file);
      var imagen = new Image();

      function liberar() {
        URL.revokeObjectURL(urlTemporal);
      }

      imagen.onload = function () {
        try {
          var dimensiones = calcularDimensiones(imagen.naturalWidth, imagen.naturalHeight, anchoMax);
          var canvas = document.createElement("canvas");
          canvas.width = dimensiones.ancho;
          canvas.height = dimensiones.alto;

          var contexto = canvas.getContext("2d");
          contexto.drawImage(imagen, 0, 0, dimensiones.ancho, dimensiones.alto);

          comprimirCanvas(canvas, calidad)
            .then(function (blob) {
              return construirEvidencia(blob, dimensiones.ancho, dimensiones.alto, calidad);
            })
            .then(function (evidencia) {
              liberar();
              resolve(evidencia);
            })
            .catch(function (error) {
              liberar();
              reject(error && error.codigo ? error : normalizarErrorCamara(error));
            });
        } catch (error) {
          liberar();
          reject(normalizarErrorCamara(error));
        }
      };

      imagen.onerror = function () {
        liberar();
        reject(
          crearErrorCamara("ARCHIVO_INVALIDO", "No fue posible leer la imagen seleccionada."),
        );
      };

      imagen.src = urlTemporal;
    });
  }

  function blobADataURL(blob) {
    return new Promise(function (resolve, reject) {
      if (!blob) {
        reject(crearErrorCamara("BLOB_INVALIDO", "No se recibió una imagen para convertir."));
        return;
      }

      var lector = new FileReader();

      lector.onload = function () {
        resolve(lector.result);
      };

      lector.onerror = function () {
        reject(
          crearErrorCamara("LECTURA_FALLIDA", "No fue posible convertir la imagen en DataURL."),
        );
      };

      lector.readAsDataURL(blob);
    });
  }

  global.addEventListener("pagehide", detenerCamara);

  global.CameraHelper = {
    estaSoportada: estaSoportada,
    iniciarCamara: iniciarCamara,
    detenerCamara: detenerCamara,
    alternarCamara: alternarCamara,
    capturarFoto: capturarFoto,
    procesarArchivo: procesarArchivo,
    blobADataURL: blobADataURL,
  };
})(window);
