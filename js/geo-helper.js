/*
 * geo-helper.js
 * Módulo reutilizable de geolocalización para CheckIn Águila.
 * Integrante 3: ubicación, calidad de señal y apoyo al Plan B de RN-02.
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías.
 * - Sin async/await: toda la asincronía usa new Promise() y .then()/.catch().
 * - No calcula distancias ni Haversine: eso corresponde al Integrante 4.
 */

(function (global) {
  "use strict";

  var OPCIONES_POR_DEFECTO = {
    enableHighAccuracy: true,
    timeout: 15000,
    maximumAge: 0,
  };

  function crearErrorGeolocalizacion(codigo, mensaje) {
    var error = new Error(mensaje);
    error.codigo = codigo;
    error.mensaje = mensaje;
    return error;
  }

  function traducirErrorGeolocalizacion(error) {
    switch (error && error.code) {
      case 1: // PERMISSION_DENIED
        return "Permiso de ubicación denegado. Puedes ingresar tu zona manualmente.";
      case 2: // POSITION_UNAVAILABLE
        return "No fue posible determinar tu ubicación (señal GPS o Wi-Fi no disponible).";
      case 3: // TIMEOUT
        return "Se agotó el tiempo de espera intentando obtener las coordenadas.";
      default:
        return "Ocurrió un error inesperado al consultar la ubicación.";
    }
  }

  function codigoDesdeErrorGeolocalizacion(error) {
    switch (error && error.code) {
      case 1:
        return "PERMISSION_DENIED";
      case 2:
        return "POSITION_UNAVAILABLE";
      case 3:
        return "TIMEOUT";
      default:
        return "POSITION_UNAVAILABLE";
    }
  }

  function obtenerUbicacionActual(opcionesPersonalizadas) {
    var opciones = Object.assign({}, OPCIONES_POR_DEFECTO, opcionesPersonalizadas || {});

    return new Promise(function (resolve, reject) {
      if (global.isSecureContext === false) {
        reject(
          crearErrorGeolocalizacion(
            "INSEGURO",
            "La geolocalización requiere HTTPS o localhost. Abre la app en un contexto seguro.",
          ),
        );
        return;
      }

      if (!navigator.geolocation) {
        reject(
          crearErrorGeolocalizacion(
            "NO_SOPORTADO",
            "Este navegador no soporta la API de Geolocalización.",
          ),
        );
        return;
      }

      navigator.geolocation.getCurrentPosition(
        function (posicion) {
          resolve({
            latitud: posicion.coords.latitude,
            longitud: posicion.coords.longitude,
            precisionMetros: Math.round(posicion.coords.accuracy),
            timestamp: posicion.timestamp,
          });
        },
        function (error) {
          reject(
            crearErrorGeolocalizacion(
              codigoDesdeErrorGeolocalizacion(error),
              traducirErrorGeolocalizacion(error),
            ),
          );
        },
        opciones,
      );
    });
  }

  function consultarEstadoPermisoGeo() {
    if (!navigator.permissions || typeof navigator.permissions.query !== "function") {
      return Promise.resolve("prompt");
    }

    try {
      return navigator.permissions
        .query({ name: "geolocation" })
        .then(function (resultado) {
          return resultado.state;
        })
        .catch(function () {
          return "prompt";
        });
    } catch (error) {
      return Promise.resolve("prompt");
    }
  }

  function evaluarCalidadSenal(precisionMetros) {
    if (typeof precisionMetros !== "number" || !isFinite(precisionMetros) || precisionMetros < 0) {
      return "invalida";
    }

    if (precisionMetros <= 40) {
      return "valida";
    }

    if (precisionMetros <= 100) {
      return "baja";
    }

    return "invalida";
  }

  function obtenerUbicacionParaPunto(punto) {
    if (!punto || typeof punto !== "object") {
      return Promise.resolve({
        ok: false,
        codigo: "SIN_PUNTO",
        mensaje: "No hay un punto de control seleccionado para validar la ubicación.",
        requierePlanB: true,
      });
    }

    if (punto.esInteriorSinGPS === true) {
      return Promise.resolve({
        ok: false,
        codigo: "SIN_GPS",
        mensaje:
          "El punto está marcado como interior sin GPS. Usa el Plan B capturando el código de zona.",
        requierePlanB: true,
      });
    }

    return obtenerUbicacionActual()
      .then(function (ubicacion) {
        var calidad = evaluarCalidadSenal(ubicacion.precisionMetros);

        return {
          ok: true,
          latitud: ubicacion.latitud,
          longitud: ubicacion.longitud,
          precisionMetros: ubicacion.precisionMetros,
          timestamp: ubicacion.timestamp,
          calidad: calidad,
          requierePlanB: calidad === "invalida",
        };
      })
      .catch(function (error) {
        return {
          ok: false,
          codigo: (error && error.codigo) || "POSITION_UNAVAILABLE",
          mensaje:
            (error && (error.mensaje || error.message)) ||
            "No fue posible obtener la ubicación del dispositivo.",
          requierePlanB: true,
        };
      });
  }

  global.GeoHelper = {
    obtenerUbicacionActual: obtenerUbicacionActual,
    obtenerUbicacionParaPunto: obtenerUbicacionParaPunto,
    evaluarCalidadSenal: evaluarCalidadSenal,
    consultarEstadoPermisoGeo: consultarEstadoPermisoGeo,
    traducirErrorGeolocalizacion: traducirErrorGeolocalizacion,
  };
})(window);
