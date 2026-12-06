/*
 * rondin-engine.js
 * Motor de sesión y bitácora para CheckIn Águila.
 * Integrante 4 (Fase 3): sesiones, folios, timestamps y guardado en outbox.
 *
 * Responsabilidades:
 * - Crear, restaurar y descartar la sesión del rondín (localStorage).
 * - Abrir y cerrar puntos generando folios y timestamps del reloj del sistema.
 * - Escribir RegistroRondin en outbox_rondines (wrapper de I2).
 * - Derivar el estado de RN-03 desde IndexedDB, que es la fuente de verdad.
 * - Pintar el panel de sesión (vista-punto) y la lista del outbox (vista-outbox).
 *
 * Eventos emitidos:
 * - "rondin:iniciado"      -> {sesion}
 * - "rondin:actualizado"   -> {sesion}
 * - "rondin:punto-cerrado" -> {registro}
 * - "rondin:descartado"    -> {}
 *
 * RN-07: timestampInicio y timestampCierre se toman del reloj del sistema al
 * abrir y cerrar el punto; no existen campos editables por el usuario.
 * Un registro con estado distinto de "pendiente" queda bloqueado (I2 no expone
 * API de modificación de contenido, solo de cambio de estado).
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías y sin async/await.
 * - No reimplementa IndexedDB (usa db-helper.js) ni registra el Service Worker.
 * - Todas las consultas al DOM son null-safe (patrón de I3).
 */

(function (global) {
  "use strict";

  var CLAVE_SESION = "checkin-aguila-sesion-v1";

  var sesion = null;
  var pinturaProgramada = false;

  // ------------------------------------------------------------ Utilidades

  function porId(id) {
    return document.getElementById(id);
  }

  function fijarTexto(elemento, texto) {
    if (!elemento) return;
    elemento.textContent = texto;
  }

  function vaciar(elemento) {
    if (!elemento) return;
    while (elemento.firstChild) {
      elemento.removeChild(elemento.firstChild);
    }
  }

  function esTexto(valor) {
    return typeof valor === "string" && valor.trim() !== "";
  }

  function esArreglo(valor) {
    return Array.isArray(valor);
  }

  function crearError(codigo, mensaje) {
    var error = new Error(mensaje);
    error.codigo = codigo;
    return error;
  }

  /*
   * I2 rechaza el folio duplicado con un Error cuyo mensaje arranca con
   * "Folio duplicado en" (no conserva el name "ConstraintError").
   * Se usa para que cerrar el mismo punto dos veces sea idempotente.
   */
  function esDuplicado(error) {
    return (
      !!error &&
      typeof error.message === "string" &&
      error.message.indexOf("Folio duplicado en") === 0
    );
  }

  function horaLocal(timestamp) {
    if (typeof timestamp !== "number" || !isFinite(timestamp)) return "—";
    return new Date(timestamp).toLocaleTimeString();
  }

  function emitir(tipo, detalle) {
    global.dispatchEvent(new CustomEvent(tipo, { detail: detalle || {} }));
  }

  // ------------------------------------------------------- Sesión (local)

  function guardarSesionLocal() {
    try {
      if (sesion) {
        global.localStorage.setItem(CLAVE_SESION, JSON.stringify(sesion));
      } else {
        global.localStorage.removeItem(CLAVE_SESION);
      }
    } catch (error) {
      console.warn("[I4] No fue posible persistir la sesión:", error);
    }
  }

  function leerSesionLocal() {
    try {
      var crudo = global.localStorage.getItem(CLAVE_SESION);
      if (!crudo) return null;

      var datos = JSON.parse(crudo);
      if (!datos || typeof datos !== "object") return null;
      if (!esTexto(datos.idSesionRondin) || !esTexto(datos.idRuta)) return null;
      if (!esTexto(datos.idInspector)) return null;

      return datos;
    } catch (error) {
      console.warn("[I4] Sesión local ilegible, se descarta:", error);
      return null;
    }
  }

  function iniciarSesion(detalle) {
    var datos = detalle || {};

    // No se pisa una sesión en curso: se pierde el punto abierto y el folio.
    if (sesion) {
      return Promise.reject(
        crearError(
          "SESION_EN_CURSO",
          "Ya hay un rondín en curso (" +
            (esTexto(sesion.nombreRuta) ? sesion.nombreRuta : sesion.idRuta) +
            "). Descártalo antes de iniciar otro.",
        ),
      );
    }

    if (!esTexto(datos.idRuta) || !esTexto(datos.idInspector)) {
      return Promise.reject(
        crearError(
          "SOLICITUD_INVALIDA",
          "Falta la ruta o el inspector para iniciar el rondín.",
        ),
      );
    }

    sesion = {
      idSesionRondin: "SES-" + Date.now(),
      idRuta: datos.idRuta,
      idInspector: datos.idInspector,
      nombreRuta: esTexto(datos.nombreRuta) ? datos.nombreRuta : "",
      nombreInspector: esTexto(datos.nombreInspector) ? datos.nombreInspector : "",
      inicioSesion: Date.now(),
      puntoAbierto: null,
    };

    guardarSesionLocal();
    programarPintura();
    emitir("rondin:iniciado", { sesion: sesion });

    return Promise.resolve(sesion);
  }

  function descartarSesion() {
    sesion = null;
    guardarSesionLocal();
    programarPintura();
    emitir("rondin:descartado", {});
    return Promise.resolve(null);
  }

  function obtenerSesion() {
    return sesion;
  }

  // ------------------------------------------------- Catálogos de la ruta

  function obtenerCatalogos() {
    if (global.AppUI && typeof global.AppUI.obtenerCatalogos === "function") {
      return global.AppUI.obtenerCatalogos();
    }
    return { rutas: [], puntos: [], inspectores: [] };
  }

  function obtenerRutaSesion() {
    if (!sesion) return null;

    var rutas = obtenerCatalogos().rutas;
    for (var i = 0; i < rutas.length; i++) {
      if (rutas[i].idRuta === sesion.idRuta) return rutas[i];
    }
    return null;
  }

  function puntosDeSesion() {
    var ruta = obtenerRutaSesion();
    if (!ruta || !esArreglo(ruta.puntosOrdenados)) return [];

    var catalogo = obtenerCatalogos().puntos;

    return ruta.puntosOrdenados.map(function (idPunto) {
      for (var i = 0; i < catalogo.length; i++) {
        if (catalogo[i].idPunto === idPunto) return catalogo[i];
      }
      // Punto referenciado por la ruta pero ausente en el catálogo.
      return {
        idPunto: idPunto,
        nombrePunto: idPunto,
        codigoZona: "",
        checklistItems: [],
      };
    });
  }

  // ------------------------------------- Estado de RN-03 desde IndexedDB

  function listarRondinesSeguro() {
    if (typeof listarRondines !== "function") return Promise.resolve([]);
    return listarRondines().catch(function (error) {
      console.error("[I4] No fue posible leer outbox_rondines:", error);
      return [];
    });
  }

  function listarTicketsSeguro() {
    if (typeof listarTickets !== "function") return Promise.resolve([]);
    return listarTickets().catch(function (error) {
      console.error("[I4] No fue posible leer ordenes_mantenimiento:", error);
      return [];
    });
  }

  /*
   * IndexedDB es la fuente de verdad del avance: un punto está "registrado"
   * si ya tiene registro en esta sesión, "omitido" si se justificó (RN-03)
   * y "pendiente" en cualquier otro caso.
   */
  function consultarEstados() {
    var puntos = puntosDeSesion();
    var idSesion = sesion ? sesion.idSesionRondin : null;

    return listarRondinesSeguro().then(function (registros) {
      var propios = registros.filter(function (registro) {
        return (
          idSesion !== null &&
          registro &&
          registro.idSesionRondin === idSesion
        );
      });

      var estados = {};
      puntos.forEach(function (punto) {
        estados[punto.idPunto] = "pendiente";
      });

      propios.forEach(function (registro) {
        if (registro && esTexto(registro.idPunto)) {
          estados[registro.idPunto] =
            registro.omitido === true ? "omitido" : "registrado";
        }
      });

      var indiceActual = puntos.length;
      for (var i = 0; i < puntos.length; i++) {
        if (estados[puntos[i].idPunto] === "pendiente") {
          indiceActual = i;
          break;
        }
      }

      return {
        puntos: puntos,
        estados: estados,
        registros: propios,
        indiceActual: indiceActual,
        completado: puntos.length > 0 && indiceActual === puntos.length,
      };
    });
  }

  /*
   * RN-03: no se puede registrar un punto si los anteriores siguen pendientes,
   * salvo que se haya guardado la justificación de "Acceso bloqueado /
   * Área restringida" (que se persiste como omitido: true).
   */
  function verificarSecuencial(idPunto) {
    return consultarEstados().then(function (contexto) {
      var puntos = contexto.puntos;
      var indice = -1;

      for (var i = 0; i < puntos.length; i++) {
        if (puntos[i].idPunto === idPunto) {
          indice = i;
          break;
        }
      }

      if (indice === -1) {
        return {
          permitido: false,
          codigo: "PUNTO_DESCONOCIDO",
          faltantes: [],
          indice: -1,
          estadoPunto: null,
        };
      }

      var faltantes = [];
      for (var j = 0; j < indice; j++) {
        var estado = contexto.estados[puntos[j].idPunto];
        if (estado !== "registrado" && estado !== "omitido") {
          faltantes.push(puntos[j]);
        }
      }

      return {
        permitido: faltantes.length === 0,
        codigo: faltantes.length === 0 ? "OK" : "SECUENCIA",
        faltantes: faltantes,
        indice: indice,
        // Estado del punto pedido: si ya no está pendiente, no se reabre.
        estadoPunto: contexto.estados[idPunto] || "pendiente",
      };
    });
  }

  // ------------------------------------------ Apertura y cierre de punto

  function abrirPunto(idPunto) {
    if (!sesion) {
      return Promise.reject(
        crearError(
          "SIN_SESION",
          "No hay un rondín en curso. Inicia uno desde la pestaña Inicio.",
        ),
      );
    }

    if (sesion.puntoAbierto) {
      if (sesion.puntoAbierto.idPunto === idPunto) {
        return Promise.resolve(sesion.puntoAbierto);
      }
      return Promise.reject(
        crearError(
          "PUNTO_ABIERTO",
          "Ya hay un punto abierto: " + sesion.puntoAbierto.idPunto + ".",
        ),
      );
    }

    return verificarSecuencial(idPunto).then(function (verificacion) {
      if (!verificacion.permitido) {
        // Punto ausente del catálogo (o catálogo sin cargar): no es un fallo
        // de secuencia y el mensaje de RN-03 engañaría al usuario.
        if (verificacion.codigo === "PUNTO_DESCONOCIDO") {
          return Promise.reject(
            crearError(
              "PUNTO_DESCONOCIDO",
              "No se encontró el punto " +
                idPunto +
                " en el catálogo de esta ruta.",
            ),
          );
        }

        var nombres = verificacion.faltantes
          .map(function (punto) {
            return punto.nombrePunto || punto.idPunto;
          })
          .join(", ");

        return Promise.reject(
          crearError(
            "SECUENCIA",
            "RN-03: primero registra o justifica: " + nombres + ".",
          ),
        );
      }

      // Un punto ya cerrado en esta sesión no se reabre: generaría un segundo
      // folio y una segunda fila para el mismo punto en outbox_rondines.
      if (verificacion.estadoPunto === "registrado") {
        return Promise.reject(
          crearError(
            "PUNTO_YA_REGISTRADO",
            "El punto " + idPunto + " ya fue registrado en este rondín.",
          ),
        );
      }
      if (verificacion.estadoPunto === "omitido") {
        return Promise.reject(
          crearError(
            "PUNTO_YA_OMITIDO",
            "El punto " + idPunto + " ya quedó justificado como omitido.",
          ),
        );
      }

      // RN-07: el reloj del sistema marca el inicio, sin campo editable.
      sesion.puntoAbierto = {
        idPunto: idPunto,
        folioRondin: "RD-" + Date.now() + "-" + idPunto,
        timestampInicio: Date.now(),
      };

      guardarSesionLocal();
      programarPintura();
      emitir("rondin:actualizado", { sesion: sesion });

      return sesion.puntoAbierto;
    });
  }

  function cerrarPunto(datos) {
    if (!sesion || !sesion.puntoAbierto) {
      return Promise.reject(
        crearError("SIN_PUNTO_ABIERTO", "No hay un punto abierto para cerrar."),
      );
    }

    var abierto = sesion.puntoAbierto;
    var info = datos || {};

    // RN-07: timestamps del reloj del sistema, generados aquí y no editables.
    var registro = {
      folioRondin: abierto.folioRondin,
      idSesionRondin: sesion.idSesionRondin,
      idRuta: sesion.idRuta,
      idPunto: abierto.idPunto,
      idInspector: sesion.idInspector,
      timestampInicio: abierto.timestampInicio,
      timestampCierre: Date.now(),
      coordenadas: info.coordenadas || null,
      metodoValidacion: esTexto(info.metodoValidacion)
        ? info.metodoValidacion
        : null,
      respuestasChecklist: esArreglo(info.respuestasChecklist)
        ? info.respuestasChecklist
        : [],
      omitido: info.omitido === true,
      justificacion: esTexto(info.justificacion) ? info.justificacion : "",
      // estado lo asigna db-helper: "pendiente" (contrato de I2).
    };

    if (typeof agregarRondin !== "function") {
      return Promise.reject(
        crearError("SIN_DB", "db-helper.js no está disponible."),
      );
    }

    return agregarRondin(registro)
      .catch(function (error) {
        // Idempotente: si el folio ya estaba, el registro ya quedó guardado.
        if (!esDuplicado(error)) throw error;
        console.info(
          "[I4] Rondín ya guardado, se omite la reescritura:",
          registro.folioRondin,
        );
      })
      .then(function () {
        sesion.puntoAbierto = null;
        guardarSesionLocal();
        programarPintura();
        emitir("rondin:punto-cerrado", { registro: registro });
        return registro;
      });
  }

  // ----------------------------------------------------------- Pintura

  function programarPintura() {
    if (pinturaProgramada) return;
    pinturaProgramada = true;

    Promise.resolve().then(function () {
      pinturaProgramada = false;
      pintarSesion();
      pintarOutbox();
    });
  }

  function pintarSesion() {
    var panel = porId("sesion-panel");
    if (!panel) return;

    panel.hidden = false;

    if (!sesion) {
      fijarTexto(porId("sesion-ruta"), "SIN SESIÓN");
      fijarTexto(porId("sesion-titulo"), "No hay un rondín en curso");
      fijarTexto(
        porId("sesion-detalle"),
        "Ve a la pestaña Inicio para elegir inspector y ruta.",
      );
      fijarTexto(porId("sesion-aviso"), "");
      vaciar(porId("sesion-progreso"));

      var btnSinSesion = porId("btn-descartar-sesion");
      if (btnSinSesion) btnSinSesion.hidden = true;
      return;
    }

    var btn = porId("btn-descartar-sesion");
    if (btn) btn.hidden = false;

    fijarTexto(
      porId("sesion-ruta"),
      (esTexto(sesion.nombreRuta) ? sesion.nombreRuta : sesion.idRuta).toUpperCase(),
    );
    fijarTexto(
      porId("sesion-detalle"),
      "Inspector: " +
        (esTexto(sesion.nombreInspector)
          ? sesion.nombreInspector
          : sesion.idInspector),
    );

    var idSesion = sesion.idSesionRondin;

    consultarEstados()
      .then(function (contexto) {
        // La sesión pudo cambiar mientras se leía IndexedDB.
        if (!sesion || sesion.idSesionRondin !== idSesion) return;

        var puntos = contexto.puntos;
        var indice = contexto.indiceActual;
        var progreso = porId("sesion-progreso");

        if (puntos.length === 0) {
          fijarTexto(porId("sesion-titulo"), "Cargando los puntos de la ruta…");
          fijarTexto(porId("sesion-aviso"), "");
          vaciar(progreso);
          return;
        }

        if (contexto.completado) {
          fijarTexto(
            porId("sesion-titulo"),
            "Rondín completado · " + puntos.length + " punto(s)",
          );
        } else {
          fijarTexto(
            porId("sesion-titulo"),
            "Punto " +
              (indice + 1) +
              " de " +
              puntos.length +
              " · " +
              puntos[indice].nombrePunto,
          );
        }

        vaciar(progreso);
        if (progreso) {
          puntos.forEach(function (punto) {
            var span = document.createElement("span");
            var estado = contexto.estados[punto.idPunto];
            if (estado === "registrado" || estado === "omitido") {
              span.className = "completado";
            }
            progreso.appendChild(span);
          });
        }

        // Aviso de RN-03: puntos anteriores que siguen pendientes.
        var aviso = "";
        if (!contexto.completado) {
          var faltan = [];
          for (var i = 0; i < indice; i++) {
            var estadoPunto = contexto.estados[puntos[i].idPunto];
            if (estadoPunto !== "registrado" && estadoPunto !== "omitido") {
              faltan.push(puntos[i].nombrePunto);
            }
          }
          if (faltan.length > 0) {
            aviso = "RN-03 pendiente: " + faltan.join(", ");
          }
        }
        fijarTexto(porId("sesion-aviso"), aviso);
      })
      .catch(function (error) {
        console.error("[I4] No fue posible pintar la sesión:", error);
      });
  }

  function construirItemOutbox(registro) {
    var item = document.createElement("li");
    item.className = "outbox-item";

    var cabecera = document.createElement("div");
    cabecera.className = "outbox-cabecera";

    var folio = document.createElement("span");
    folio.className = "dato-mono";
    folio.textContent =
      registro.folioRondin || registro.folioTicket || "sin folio";

    var estado = esTexto(registro.estado) ? registro.estado : "pendiente";
    var badge = document.createElement("span");
    badge.className = "badge " + estado;
    badge.textContent = estado;

    cabecera.appendChild(folio);
    cabecera.appendChild(badge);

    var descripcion = document.createElement("p");
    descripcion.className = "texto-secundario";

    if (registro.folioRondin) {
      descripcion.textContent =
        "Rondín · punto " +
        (registro.idPunto || "—") +
        (registro.omitido === true ? " · omitido justificado" : "");
    } else {
      descripcion.textContent =
        "Ticket · punto " +
        (registro.idPunto || "—") +
        " · prioridad " +
        (registro.prioridad || "—");
    }

    var partes = [];
    if (typeof registro.timestampCierre === "number") {
      partes.push("cierre " + horaLocal(registro.timestampCierre));
    }
    if (esTexto(registro.metodoValidacion)) {
      partes.push(registro.metodoValidacion);
    }
    if (esArreglo(registro.respuestasChecklist)) {
      partes.push(registro.respuestasChecklist.length + " ítem(s)");
    }

    var detalle = document.createElement("p");
    detalle.className = "dato-mono";
    detalle.textContent = partes.join(" · ");

    item.appendChild(cabecera);
    item.appendChild(descripcion);
    item.appendChild(detalle);

    return item;
  }

  function pintarOutbox() {
    var lista = porId("outbox-lista");
    if (!lista) return;

    var vacio = porId("outbox-vacio");

    Promise.all([listarRondinesSeguro(), listarTicketsSeguro()])
      .then(function (listas) {
        var registros = listas[0].concat(listas[1]);

        registros.sort(function (a, b) {
          return (b.fechaCreacion || 0) - (a.fechaCreacion || 0);
        });

        vaciar(lista);
        if (vacio) vacio.hidden = registros.length > 0;

        registros.forEach(function (registro) {
          lista.appendChild(construirItemOutbox(registro));
        });
      })
      .catch(function (error) {
        console.error("[I4] No fue posible pintar la bandeja:", error);
      });
  }

  // ------------------------------------------------------------- Wiring

  function enlazar(id, manejador) {
    var elemento = porId(id);
    if (!elemento) return;
    elemento.addEventListener("click", manejador);
  }

  function iniciar() {
    sesion = leerSesionLocal();

    // AppUI publica "rondin:solicitado" al pulsar "Iniciar Rondín".
    global.addEventListener("rondin:solicitado", function (evento) {
      iniciarSesion((evento && evento.detail) || {}).catch(function (error) {
        console.error("[I4] No se pudo iniciar el rondín:", error);
        // Se muestra en la vista de inicio (null-safe) para que el usuario
        // vea por qué no avanzó, en vez de solo un error de consola.
        fijarTexto(porId("inicio-mensaje"), error.message);
        emitir("rondin:rechazado", {
          error: { codigo: error.codigo, mensaje: error.message },
        });
      });
    });

    global.addEventListener("catalogos:listos", programarPintura);
    global.addEventListener("outbox:actualizado", programarPintura);
    global.addEventListener("rondin:punto-cerrado", programarPintura);

    global.addEventListener("vista:cambiada", function (evento) {
      var detalle = evento && evento.detail;
      if (detalle && detalle.vista === "vista-outbox") {
        pintarOutbox();
      }
    });

    enlazar("btn-descartar-sesion", function () {
      descartarSesion();
    });

    pintarSesion();
    pintarOutbox();
  }

  global.RondinEngine = {
    iniciarSesion: iniciarSesion,
    descartarSesion: descartarSesion,
    obtenerSesion: obtenerSesion,
    abrirPunto: abrirPunto,
    cerrarPunto: cerrarPunto,
    verificarSecuencial: verificarSecuencial,
    consultarEstados: consultarEstados,
    puntosDeSesion: puntosDeSesion,
    refrescar: programarPintura,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})(window);
