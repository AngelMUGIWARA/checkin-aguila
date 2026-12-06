/*
 * geocerca-helper.js
 * Motor de geocercas para CheckIn Águila.
 * Integrante 4: fórmula de Haversine y validación de radio (RN-01 / RN-02).
 *
 * Responsabilidades:
 * - haversine(): distancia en metros entre dos coordenadas geográficas.
 * - validarGeocerca(): aplica RN-01 sobre el resultado de GeoHelper.
 *
 * Reglas de negocio aplicadas aquí (RN-01 de forma literal):
 * - Solo se BLOQUEA el registro cuando la precisión es válida (<= 40 m)
 *   Y la distancia excede radioGeocercaMetros.
 * - Precisión "baja" (41–100 m): NO bloquea, pero devuelve un aviso.
 * - Precisión "invalida" (> 100 m) o punto interior: requierePlanB (RN-02).
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías.
 * - Sin async/await: este módulo es síncrono puro (no hay asincronía).
 * - No consulta el DOM, no registra el Service Worker y no toca IndexedDB.
 */

(function (global) {
  "use strict";

  // Radio medio de la Tierra en metros (WGS-84 aproximado).
  var RADIO_TIERRA_METROS = 6371000;

  // RN-01: precisión máxima considerada "válida" para bloquear.
  var PRECISION_VALIDA_METROS = 40;

  // RN-02: por encima de este valor se activa el Plan B.
  var PRECISION_INVALIDA_METROS = 100;

  // Valor de respaldo si el catálogo no trae radioGeocercaMetros.
  var RADIO_POR_DEFECTO_METROS = 50;

  function gradosARadianes(grados) {
    return (grados * Math.PI) / 180;
  }

  function esNumeroValido(valor) {
    return typeof valor === "number" && isFinite(valor);
  }

  function redondear(valor, decimales) {
    var factor = Math.pow(10, decimales === undefined ? 1 : decimales);
    return Math.round(valor * factor) / factor;
  }

  /*
   * Fórmula de Haversine.
   * Devuelve la distancia en metros entre dos puntos geográficos.
   */
  function haversine(latitud1, longitud1, latitud2, longitud2) {
    if (
      !esNumeroValido(latitud1) ||
      !esNumeroValido(longitud1) ||
      !esNumeroValido(latitud2) ||
      !esNumeroValido(longitud2)
    ) {
      return null;
    }

    var phi1 = gradosARadianes(latitud1);
    var phi2 = gradosARadianes(latitud2);
    var deltaPhi = gradosARadianes(latitud2 - latitud1);
    var deltaLambda = gradosARadianes(longitud2 - longitud1);

    var senoDeltaPhi = Math.sin(deltaPhi / 2);
    var senoDeltaLambda = Math.sin(deltaLambda / 2);

    var a =
      senoDeltaPhi * senoDeltaPhi +
      Math.cos(phi1) * Math.cos(phi2) * senoDeltaLambda * senoDeltaLambda;

    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return RADIO_TIERRA_METROS * c;
  }

  /*
   * Calidad de la señal usada por RN-01 / RN-02.
   * Reutiliza GeoHelper si está disponible (mismo umbral: 40 / 100 m).
   */
  function evaluarCalidad(precisionMetros) {
    if (global.GeoHelper && typeof global.GeoHelper.evaluarCalidadSenal === "function") {
      return global.GeoHelper.evaluarCalidadSenal(precisionMetros);
    }

    if (!esNumeroValido(precisionMetros) || precisionMetros < 0) {
      return "invalida";
    }
    if (precisionMetros <= PRECISION_VALIDA_METROS) {
      return "valida";
    }
    if (precisionMetros <= PRECISION_INVALIDA_METROS) {
      return "baja";
    }
    return "invalida";
  }

  function construirResultado(datos) {
    return {
      ok: datos.ok === true,
      codigo: datos.codigo,
      mensaje: datos.mensaje || "",
      requierePlanB: datos.requierePlanB === true,
      bloqueado: datos.bloqueado === true,
      distanciaMetros:
        esNumeroValido(datos.distanciaMetros) ? redondear(datos.distanciaMetros, 1) : null,
      radioMetros: esNumeroValido(datos.radioMetros) ? datos.radioMetros : null,
      excedidoMetros:
        esNumeroValido(datos.excedidoMetros) && datos.excedidoMetros > 0
          ? redondear(datos.excedidoMetros, 1)
          : null,
      precisionMetros: esNumeroValido(datos.precisionMetros) ? datos.precisionMetros : null,
      calidad: datos.calidad || null,
      metodoValidacion: datos.metodoValidacion || null,
      advertencia: datos.advertencia || null,
    };
  }

  function leerRadioDelPunto(punto) {
    var radio = punto.radioGeocercaMetros;
    if (!esNumeroValido(radio) || radio <= 0) {
      return RADIO_POR_DEFECTO_METROS;
    }
    return radio;
  }

  /*
   * Valida la geocerca de un punto de control contra la ubicación del dispositivo.
   *
   * @param {object} punto     Catálogo de PuntosControl (latitudRef, longitudRef,
   *                           radioGeocercaMetros, esInteriorSinGPS).
   * @param {object} ubicacion Resultado de GeoHelper.obtenerUbicacionActual()
   *                           ({latitud, longitud, precisionMetros, timestamp}).
   * @returns {object} Resultado normalizado (ver construirResultado).
   */
  function validarGeocerca(punto, ubicacion) {
    if (!punto || typeof punto !== "object") {
      return construirResultado({
        ok: false,
        codigo: "SIN_PUNTO",
        mensaje: "No hay un punto de control seleccionado para validar la geocerca.",
        requierePlanB: true,
      });
    }

    // RN-02: zona interior / sótano sin GPS -> Plan B sin encender el GPS.
    if (punto.esInteriorSinGPS === true) {
      return construirResultado({
        ok: false,
        codigo: "SIN_GPS",
        mensaje:
          "El punto está marcado como interior sin GPS. Activa el Plan B capturando el código de zona rotulado en el muro.",
        requierePlanB: true,
        radioMetros: leerRadioDelPunto(punto),
      });
    }

    if (
      !ubicacion ||
      typeof ubicacion !== "object" ||
      !esNumeroValido(ubicacion.latitud) ||
      !esNumeroValido(ubicacion.longitud)
    ) {
      return construirResultado({
        ok: false,
        codigo: "SIN_UBICACION",
        mensaje: "El dispositivo no entregó coordenadas válidas para comparar la geocerca.",
        requierePlanB: true,
        radioMetros: leerRadioDelPunto(punto),
      });
    }

    var precisionMetros = ubicacion.precisionMetros;
    var calidad = evaluarCalidad(precisionMetros);
    var radioMetros = leerRadioDelPunto(punto);

    var distanciaMetros = haversine(
      ubicacion.latitud,
      ubicacion.longitud,
      punto.latitudRef,
      punto.longitudRef,
    );

    if (distanciaMetros === null) {
      return construirResultado({
        ok: false,
        codigo: "SIN_UBICACION",
        mensaje: "No fue posible calcular la distancia hacia el punto de control.",
        requierePlanB: true,
        radioMetros: radioMetros,
        precisionMetros: precisionMetros,
        calidad: calidad,
      });
    }

    var excedidoMetros = distanciaMetros - radioMetros;
    var fueraDeRadio = excedidoMetros > 0;

    // RN-02: precisión insuficiente (> 100 m) -> Plan B.
    if (calidad === "invalida") {
      return construirResultado({
        ok: false,
        codigo: "PRECISION_INVALIDA",
        mensaje:
          "La precisión GPS es insuficiente (" +
          precisionMetros +
          " m). Se activa el Plan B de verificación física.",
        requierePlanB: true,
        distanciaMetros: distanciaMetros,
        radioMetros: radioMetros,
        excedidoMetros: excedidoMetros,
        precisionMetros: precisionMetros,
        calidad: calidad,
      });
    }

    // RN-01 (literal): se bloquea SOLO con precisión válida (<= 40 m)
    // y distancia mayor que el radio de la geocerca.
    if (calidad === "valida" && fueraDeRadio) {
      return construirResultado({
        ok: false,
        codigo: "FUERA_DE_RADIO",
        mensaje:
          "Estás " +
          redondear(excedidoMetros, 1) +
          " m fuera de la geocerca (radio " +
          radioMetros +
          " m). Acércate al punto de control para registrarlo.",
        bloqueado: true,
        distanciaMetros: distanciaMetros,
        radioMetros: radioMetros,
        excedidoMetros: excedidoMetros,
        precisionMetros: precisionMetros,
        calidad: calidad,
      });
    }

    var advertencia = null;
    if (calidad === "baja") {
      advertencia =
        "Precisión baja (" +
        precisionMetros +
        " m): la distancia calculada es " +
        redondear(distanciaMetros, 1) +
        " m sobre un radio de " +
        radioMetros +
        " m. Verifica físicamente el punto.";
    } else if (fueraDeRadio) {
      advertencia =
        "Fuera de la geocerca por " +
        redondear(excedidoMetros, 1) +
        " m, pero la precisión no permite bloquear el registro.";
    }

    return construirResultado({
      ok: true,
      codigo: "OK",
      mensaje:
        "Dentro de la geocerca: " +
        redondear(distanciaMetros, 1) +
        " m sobre un radio de " +
        radioMetros +
        " m.",
      distanciaMetros: distanciaMetros,
      radioMetros: radioMetros,
      excedidoMetros: excedidoMetros,
      precisionMetros: precisionMetros,
      calidad: calidad,
      metodoValidacion: "gps_geocerca",
      advertencia: advertencia,
    });
  }

  /*
   * Resultado esperado del Plan B: el código de zona capturado en el punto
   * debe coincidir con el rotulado en el muro (catálogo codigoZona).
   */
  function validarCodigoInterior(punto, codigoCapturado) {
    if (!punto || typeof punto !== "object") {
      return {
        ok: false,
        codigo: "SIN_PUNTO",
        mensaje: "No hay un punto de control para validar el código de zona.",
      };
    }

    var esperado = typeof punto.codigoZona === "string" ? punto.codigoZona.trim() : "";
    var capturado =
      typeof codigoCapturado === "string" ? codigoCapturado.trim() : "";

    if (esperado === "") {
      return {
        ok: false,
        codigo: "SIN_CODIGO",
        mensaje: "El punto no tiene un código de zona definido en el catálogo.",
      };
    }

    if (capturado === "") {
      return {
        ok: false,
        codigo: "CODIGO_VACIO",
        mensaje: "Captura el código de zona rotulado en el muro del punto de control.",
      };
    }

    if (capturado.toUpperCase() !== esperado.toUpperCase()) {
      return {
        ok: false,
        codigo: "CODIGO_INCORRECTO",
        mensaje: "El código capturado no coincide con la zona de este punto de control.",
      };
    }

    return {
      ok: true,
      codigo: "OK",
      mensaje: "Código de zona verificado. Plan B completado.",
      metodoValidacion: "codigo_interior",
    };
  }

  global.GeocercaHelper = {
    haversine: haversine,
    validarGeocerca: validarGeocerca,
    validarCodigoInterior: validarCodigoInterior,
    evaluarCalidad: evaluarCalidad,
    RADIO_TIERRA_METROS: RADIO_TIERRA_METROS,
    PRECISION_VALIDA_METROS: PRECISION_VALIDA_METROS,
    PRECISION_INVALIDA_METROS: PRECISION_INVALIDA_METROS,
  };
})(window);
