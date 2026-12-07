/*
 * punto-ui.js
 * Punto de control: geocerca, Plan B y checklist.
 * Integrante 4 (Fase 4): RN-01 a RN-04.
 *
 * Responsabilidades:
 * - Abrir el punto pendiente del rondín y pintar sus datos.
 * - Validar la geocerca con GeocercaHelper (RN-01 / RN-02).
 * - Plan B por código de zona cuando no hay GPS fiable (RN-02).
 * - Checklist obligatorio con tres opciones por ítem (RN-04).
 * - Justificación de acceso bloqueado (RN-03).
 * - Fase 5: no abre el siguiente punto mientras haya fallas sin ticket (RN-05).
 *
 * Eventos emitidos:
 * - "punto:abierto"     -> {punto, folioRondin}
 * - "punto:geocerca"    -> {resultado}
 * - "punto:registrado"  -> {registro}
 * - "punto:omitido"     -> {registro}
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías y sin async/await.
 * - No reimplementa IndexedDB (usa db-helper.js) ni calcula geocercas
 *   (usa geocerca-helper.js): solo orquesta y pinta.
 * - Todas las consultas al DOM son null-safe (patrón de I3).
 */

(function (global) {
  "use strict";

  // Estado del punto en pantalla (se conserva al cambiar de pestaña).
  var puntoActual = null;
  var registroAbierto = null; // {idPunto, folioRondin, timestampInicio}
  var ubicacion = null; // última fix válida, se envía al registro
  var geocercaOk = false;
  var metodoValidacion = null;
  var respuestas = []; // paralelo a checklistItems: "ok" | "falla" | "no-aplica" | null
  var geocercaEnCurso = false;
  var panelListo = false; // evita repintar y borrar las respuestas del checklist
  var mensajeExito = "";

  // ------------------------------------------------------------ Utilidades

  function porId(id) {
    return document.getElementById(id);
  }

  function fijarTexto(elemento, texto) {
    if (!elemento) return;
    elemento.textContent = texto;
  }

  function mostrar(elemento, visible) {
    if (!elemento) return;
    elemento.hidden = !visible;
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

  function emitir(tipo, detalle) {
    global.dispatchEvent(new CustomEvent(tipo, { detail: detalle || {} }));
  }

  function hayModulos() {
    return (
      typeof global.RondinEngine === "object" &&
      global.RondinEngine !== null &&
      typeof global.GeocercaHelper === "object" &&
      global.GeocercaHelper !== null
    );
  }

  function contarRespondidas() {
    var total = respuestas.length;
    var respondidas = 0;
    for (var i = 0; i < total; i++) {
      if (respuestas[i]) respondidas++;
    }
    return { total: total, respondidas: respondidas };
  }

  function buscarPunto(puntos, idPunto) {
    if (!Array.isArray(puntos)) return null;
    for (var i = 0; i < puntos.length; i++) {
      if (puntos[i] && puntos[i].idPunto === idPunto) return puntos[i];
    }
    return null;
  }

  // ------------------------------------------------------- Estado del botón

  function actualizarBoton() {
    var boton = porId("btn-registrar-punto");
    if (!boton) return;

    var cuenta = contarRespondidas();
    var checklistCompleto = cuenta.total === 0 || cuenta.respondidas === cuenta.total;

    boton.textContent = "Registrar punto";
    boton.disabled = !(geocercaOk && checklistCompleto);

    var pista = "";
    if (!geocercaOk) {
      pista = "Falta validar la geocerca (o completar el Plan B).";
    } else if (!checklistCompleto) {
      pista =
        "Falta responder " +
        (cuenta.total - cuenta.respondidas) +
        " ítem(s) del checklist (RN-04).";
    }
    fijarTexto(porId("registro-hint"), pista);
  }

  function actualizarContador() {
    var cuenta = contarRespondidas();
    fijarTexto(
      porId("checklist-contador"),
      cuenta.respondidas +
        " de " +
        cuenta.total +
        " respondidos" +
        (cuenta.respondidas === cuenta.total ? "" : " · obligatorio (RN-04)"),
    );
  }

  // ------------------------------------------------------------- Checklist

  function pintarChecklist(punto) {
    var contenedor = porId("checklist-bloque");
    var lista = porId("checklist-lista");
    if (!contenedor || !lista) return;

    var items = Array.isArray(punto.checklistItems) ? punto.checklistItems : [];
    respuestas = [];
    vaciar(lista);

    if (items.length === 0) {
      mostrar(contenedor, false);
      return;
    }

    mostrar(contenedor, true);

    items.forEach(function (texto, indice) {
      respuestas.push(null);

      var fila = document.createElement("div");
      fila.className = "checklist-fila";

      var etiqueta = document.createElement("p");
      etiqueta.className = "checklist-texto";
      etiqueta.textContent = indice + 1 + ". " + texto;
      fila.appendChild(etiqueta);

      var grupo = document.createElement("div");
      grupo.className = "opciones";

      [
        ["ok", "OK"],
        ["falla", "Falla"],
        ["no-aplica", "No aplica"],
      ].forEach(function (par) {
        var boton = document.createElement("button");
        boton.type = "button";
        boton.className = "opcion";
        boton.textContent = par[1];
        boton.setAttribute("data-indice", String(indice));
        boton.setAttribute("data-respuesta", par[0]);
        grupo.appendChild(boton);
      });

      fila.appendChild(grupo);
      lista.appendChild(fila);
    });

    actualizarContador();
  }

  function manejarChecklist(evento) {
    var boton = evento.target;
    if (!boton || typeof boton.getAttribute !== "function") return;

    var respuesta = boton.getAttribute("data-respuesta");
    var indice = boton.getAttribute("data-indice");
    if (!respuesta || indice === null) return;

    var posicion = parseInt(indice, 10);
    if (isNaN(posicion) || posicion < 0 || posicion >= respuestas.length) return;

    respuestas[posicion] = respuesta;

    // Solo la opción elegida de esa fila queda coloreada.
    var grupo = boton.parentNode;
    if (grupo && grupo.querySelectorAll) {
      var hermanos = grupo.querySelectorAll("button.opcion");
      Array.prototype.forEach.call(hermanos, function (hermano) {
        hermano.className = "opcion";
      });
    }
    boton.className = "opcion " + respuesta;

    actualizarContador();
    actualizarBoton();
  }

  // -------------------------------------------------------------- Geocerca

  function pintarBadge(texto, clase) {
    var badge = porId("geocerca-badge");
    if (!badge) return;
    badge.className = "badge " + clase;
    badge.textContent = texto;
    mostrar(badge, true);
  }

  function mostrarPlanB(mensaje) {
    geocercaOk = false;
    metodoValidacion = null;

    mostrar(porId("planb-bloque"), true);
    fijarTexto(porId("planb-ayuda"), "Captura el código de zona rotulado en el muro.");
    fijarTexto(porId("planb-estado"), "");
    fijarTexto(porId("geocerca-estado"), mensaje);
    fijarTexto(porId("geocerca-detalle"), "");
    fijarTexto(porId("geocerca-aviso"), "");
    pintarBadge("Plan B", "pendiente");

    var entrada = porId("planb-codigo");
    var boton = porId("btn-planb-verificar");
    if (entrada) {
      entrada.disabled = false;
      entrada.value = "";
    }
    if (boton) boton.disabled = false;

    actualizarBoton();
  }

  function aplicarGeocerca(resultado) {
    var detalle = [];
    if (resultado.distanciaMetros !== null && resultado.radioMetros !== null) {
      detalle.push(
        "distancia " + resultado.distanciaMetros + " m / radio " + resultado.radioMetros + " m",
      );
    }
    if (resultado.precisionMetros !== null) {
      detalle.push("precisión ±" + resultado.precisionMetros + " m");
    }
    fijarTexto(porId("geocerca-detalle"), detalle.join(" · "));
    fijarTexto(porId("geocerca-estado"), resultado.mensaje);
    fijarTexto(porId("geocerca-aviso"), "");

    if (resultado.ok === true) {
      geocercaOk = true;
      metodoValidacion = resultado.metodoValidacion || "gps_geocerca";
      mostrar(porId("planb-bloque"), false);
      pintarBadge("Dentro", "sincronizado");
      // Precisión baja (41–100 m) no bloquea, pero avisa (RN-01 literal).
      fijarTexto(porId("geocerca-aviso"), resultado.advertencia || "");
    } else if (resultado.bloqueado === true) {
      geocercaOk = false;
      metodoValidacion = null;
      mostrar(porId("planb-bloque"), false);
      pintarBadge("Bloqueado", "critica");
      fijarTexto(
        porId("geocerca-aviso"),
        "RN-01: no se permite registrar desde fuera de la geocerca.",
      );
    } else {
      geocercaOk = false;
      metodoValidacion = null;
      mostrar(porId("planb-bloque"), resultado.requierePlanB === true);
      if (resultado.requierePlanB === true) {
        fijarTexto(porId("planb-ayuda"), "Captura el código de zona rotulado en el muro.");
        fijarTexto(porId("planb-estado"), "");
      }
      pintarBadge("Plan B", "pendiente");
    }

    actualizarBoton();
    emitir("punto:geocerca", { resultado: resultado });
  }

  function validarGeocerca() {
    if (!puntoActual || geocercaEnCurso) return;

    if (typeof global.GeoHelper !== "object" || global.GeoHelper === null) {
      mostrarPlanB("El módulo de geolocalización no está disponible.");
      return;
    }

    geocercaEnCurso = true;
    var boton = porId("btn-validar-geocerca");
    if (boton) {
      boton.disabled = true;
      boton.textContent = "Obteniendo ubicación…";
    }
    fijarTexto(porId("geocerca-estado"), "Solicitando ubicación al dispositivo…");
    fijarTexto(porId("geocerca-detalle"), "");
    fijarTexto(porId("geocerca-aviso"), "");

    global.GeoHelper.obtenerUbicacionParaPunto(puntoActual)
      .then(function (respuesta) {
        if (!respuesta || respuesta.ok !== true) {
          mostrarPlanB(
            (respuesta && respuesta.mensaje) ||
              "Sin ubicación disponible. Usa el Plan B.",
          );
          return;
        }

        ubicacion = {
          latitud: respuesta.latitud,
          longitud: respuesta.longitud,
          precisionMetros: respuesta.precisionMetros,
          timestamp: respuesta.timestamp,
        };

        // GeocercaHelper decide RN-01 / RN-02 con la misma fix.
        aplicarGeocerca(global.GeocercaHelper.validarGeocerca(puntoActual, ubicacion));
      })
      .catch(function (error) {
        mostrarPlanB(
          (error && (error.mensaje || error.message)) ||
            "No fue posible obtener la ubicación. Usa el Plan B.",
        );
      })
      .then(function () {
        geocercaEnCurso = false;
        var botonFinal = porId("btn-validar-geocerca");
        if (botonFinal) {
          botonFinal.disabled = false;
          botonFinal.textContent = "Permitir ubicación y validar";
        }
      });
  }

  function verificarPlanB() {
    if (!puntoActual || !global.GeocercaHelper) return;

    var entrada = porId("planb-codigo");
    var codigo = entrada ? entrada.value : "";
    var resultado = global.GeocercaHelper.validarCodigoInterior(puntoActual, codigo);

    if (resultado.ok === true) {
      geocercaOk = true;
      metodoValidacion = resultado.metodoValidacion || "codigo_interior";
      fijarTexto(porId("geocerca-estado"), "Verificado con Plan B (código de zona).");
      fijarTexto(porId("geocerca-aviso"), "");
      pintarBadge("Plan B OK", "sincronizado");
      fijarTexto(porId("planb-estado"), resultado.mensaje);
      if (entrada) entrada.disabled = true;
      var boton = porId("btn-planb-verificar");
      if (boton) boton.disabled = true;
    } else {
      geocercaOk = false;
      metodoValidacion = null;
      fijarTexto(porId("planb-estado"), resultado.mensaje);
    }

    actualizarBoton();
  }

  // ------------------------------------------------------------ Pintura

  function ocultarTrabajo() {
    mostrar(porId("punto-trabajo"), false);
    mostrar(porId("punto-bloqueo"), false);
    mostrar(porId("btn-ir-ticket"), false);
  }

  // RN-05: registros con falla que aún no tienen ticket (los calcula TicketUI).
  function ticketsPendientes() {
    if (!global.TicketUI || typeof global.TicketUI.listarPendientes !== "function") {
      return Promise.resolve([]);
    }
    return global.TicketUI.listarPendientes().catch(function (error) {
      console.error("[I4] No fue posible consultar tickets pendientes:", error);
      return [];
    });
  }

  function pintarBloqueoTicket(pendientesTicket) {
    var panel = porId("punto-panel");
    if (!panel) return;

    puntoActual = null;
    registroAbierto = null;
    panelListo = false;

    mostrar(panel, true);
    ocultarTrabajo();
    pintarExito();

    var nombres = pendientesTicket
      .map(function (pendiente) {
        return pendiente.punto && pendiente.punto.nombrePunto
          ? pendiente.punto.nombrePunto
          : pendiente.registro.idPunto;
      })
      .join(", ");

    fijarTexto(porId("punto-zona"), "RN-05 · TICKET OBLIGATORIO");
    fijarTexto(porId("punto-nombre"), "Crea el ticket de mantenimiento antes de avanzar");
    fijarTexto(porId("punto-folio"), "");
    fijarTexto(
      porId("punto-bloqueo"),
      "Hallazgos sin ticket ni foto de evidencia: " + nombres + ".",
    );
    mostrar(porId("punto-bloqueo"), true);
    mostrar(porId("btn-ir-ticket"), true);
  }

  function irATicket() {
    if (global.AppUI && typeof global.AppUI.navegarAVista === "function") {
      global.AppUI.navegarAVista("vista-ticket");
    }
  }

  function pintarExito() {
    var elemento = porId("punto-exito");
    if (elemento && mensajeExito) {
      fijarTexto(elemento, mensajeExito);
      mostrar(elemento, true);
      mensajeExito = "";
    } else {
      mostrar(elemento, false);
    }
  }

  function pintarPunto(punto, registro) {
    var panel = porId("punto-panel");
    if (!panel) return;

    puntoActual = punto;
    registroAbierto = registro;
    ubicacion = null;
    geocercaOk = false;
    metodoValidacion = null;
    panelListo = true;

    mostrar(panel, true);
    mostrar(porId("punto-trabajo"), true);
    mostrar(porId("punto-bloqueo"), false);
    mostrar(porId("btn-ir-ticket"), false);
    pintarExito();

    var interior = punto.esInteriorSinGPS === true;
    fijarTexto(
      porId("punto-zona"),
      (esTexto(punto.codigoZona) ? "Zona " + punto.codigoZona : punto.idPunto) +
        " · radio " +
        (punto.radioGeocercaMetros || 0) +
        " m" +
        (interior ? " · interior sin GPS" : ""),
    );
    fijarTexto(porId("punto-nombre"), punto.nombrePunto || punto.idPunto);
    fijarTexto(
      porId("punto-folio"),
      registro ? "Folio " + registro.folioRondin : "",
    );

    var botonValidar = porId("btn-validar-geocerca");
    if (interior) {
      // RN-02: el punto es interior, no se enciende el GPS.
      mostrar(botonValidar, false);
      mostrar(porId("planb-bloque"), true);
      fijarTexto(porId("geocerca-estado"), "Plan B activo (RN-02): punto interior sin GPS.");
      fijarTexto(porId("geocerca-detalle"), "");
      fijarTexto(porId("geocerca-aviso"), "");
      fijarTexto(porId("planb-ayuda"), "Captura el código de zona rotulado en el muro.");
      fijarTexto(porId("planb-estado"), "");
      pintarBadge("Plan B", "pendiente");
      var entrada = porId("planb-codigo");
      var botonPlanb = porId("btn-planb-verificar");
      if (entrada) {
        entrada.disabled = false;
        entrada.value = "";
      }
      if (botonPlanb) botonPlanb.disabled = false;
    } else {
      mostrar(botonValidar, true);
      mostrar(porId("planb-bloque"), false);
      fijarTexto(
        porId("geocerca-estado"),
        "Sin validar. Confirma tu ubicación para compararla con la geocerca.",
      );
      fijarTexto(porId("geocerca-detalle"), "");
      fijarTexto(porId("geocerca-aviso"), "");
      mostrar(porId("geocerca-badge"), false);
    }

    mostrar(porId("btn-no-puede-acceder"), true);
    mostrar(porId("justificacion-bloque"), false);
    fijarTexto(porId("justificacion-estado"), "");

    pintarChecklist(punto);
    actualizarBoton();

    if (registro) {
      emitir("punto:abierto", { punto: punto, folioRondin: registro.folioRondin });
    }
  }

  function pintarCompletado(contexto) {
    var panel = porId("punto-panel");
    if (!panel) return;

    puntoActual = null;
    registroAbierto = null;
    panelListo = false;

    mostrar(panel, true);
    ocultarTrabajo();
    pintarExito();

    fijarTexto(porId("punto-zona"), "RONDÍN COMPLETADO");
    fijarTexto(porId("punto-nombre"), "Todos los puntos fueron revisados");
    fijarTexto(porId("punto-folio"), contexto.puntos.length + " punto(s) en la ruta");
  }

  function pintarError(error) {
    var panel = porId("punto-panel");
    if (!panel) return;

    puntoActual = null;
    registroAbierto = null;
    panelListo = false;

    mostrar(panel, true);
    ocultarTrabajo();
    mostrar(porId("punto-exito"), false);

    fijarTexto(porId("punto-zona"), "NO SE PUDO ABRIR EL PUNTO");
    fijarTexto(porId("punto-nombre"), "Revisa la secuencia de la ruta");
    fijarTexto(porId("punto-folio"), "");
    fijarTexto(porId("punto-bloqueo"), error && error.message ? error.message : String(error));
    mostrar(porId("punto-bloqueo"), true);
  }

  function limpiar() {
    puntoActual = null;
    registroAbierto = null;
    ubicacion = null;
    geocercaOk = false;
    metodoValidacion = null;
    respuestas = [];
    panelListo = false;
    mensajeExito = "";
    mostrar(porId("punto-panel"), false);
  }

  // ------------------------------------------------------------ Carga

  function cargarPunto() {
    var panel = porId("punto-panel");
    if (!panel) return;

    if (!hayModulos()) {
      limpiar();
      return;
    }

    var sesion = global.RondinEngine.obtenerSesion();
    if (!sesion) {
      limpiar();
      return;
    }

    global.RondinEngine.consultarEstados()
      .then(function (contexto) {
        var puntos = contexto.puntos || [];

        // Si ya hay un punto abierto se retoma tal cual: conserva el folio
        // y las respuestas del checklist hechas hasta ahora.
        if (sesion.puntoAbierto) {
          var yaAbierto = buscarPunto(puntos, sesion.puntoAbierto.idPunto);
          if (yaAbierto) {
            if (panelListo && puntoActual && puntoActual.idPunto === yaAbierto.idPunto) {
              return;
            }
            pintarPunto(yaAbierto, sesion.puntoAbierto);
            return;
          }
        }

        // RN-05: no se avanza al siguiente punto mientras haya fallas sin ticket.
        return ticketsPendientes().then(function (pendientesTicket) {
          if (pendientesTicket.length > 0) {
            pintarBloqueoTicket(pendientesTicket);
            return;
          }

          if (contexto.completado || puntos.length === 0) {
            pintarCompletado(contexto);
            return;
          }

          var punto = puntos[contexto.indiceActual];
          if (!punto) {
            pintarCompletado(contexto);
            return;
          }

          // Mismo punto ya pintado: no se repinta (se perderían las respuestas).
          if (panelListo && puntoActual && puntoActual.idPunto === punto.idPunto) {
            return;
          }

          return global.RondinEngine.abrirPunto(punto.idPunto).then(function (registro) {
            pintarPunto(punto, registro);
          });
        });
      })
      .catch(function (error) {
        console.error("[I4] No fue posible cargar el punto:", error);
        pintarError(error);
      });
  }

  // ------------------------------------------------------ Cierre / omisión

  function checklistCompleto() {
    var cuenta = contarRespondidas();
    return cuenta.total === 0 || cuenta.respondidas === cuenta.total;
  }

  function registrarPunto() {
    if (!puntoActual || !registroAbierto || geocercaEnCurso) return;

    if (!geocercaOk) {
      fijarTexto(porId("registro-hint"), "Valida la geocerca antes de registrar.");
      return;
    }
    if (!checklistCompleto()) {
      fijarTexto(
        porId("registro-hint"),
        "RN-04: responde todos los ítems del checklist antes de registrar.",
      );
      return;
    }

    var boton = porId("btn-registrar-punto");
    if (boton) {
      boton.disabled = true;
      boton.textContent = "Guardando…";
    }
    fijarTexto(porId("registro-hint"), "");

    global.RondinEngine.cerrarPunto({
      coordenadas: ubicacion,
      metodoValidacion: metodoValidacion,
      respuestasChecklist: respuestas.slice(),
    })
      .then(function (registro) {
        var cuenta = contarRespondidas();
        var fallas = 0;
        for (var i = 0; i < respuestas.length; i++) {
          if (respuestas[i] === "falla") fallas++;
        }

        mensajeExito =
          "Registrado: " +
          registro.folioRondin +
          " · " +
          (registro.metodoValidacion || "sin método") +
          (fallas > 0 ? " · " + fallas + " falla(s)" : " · " + cuenta.respondidas + " ítem(s)");

        // Se avanza al siguiente punto pendiente de la ruta.
        cargarPunto();
        emitir("punto:registrado", { registro: registro });
      })
      .catch(function (error) {
        console.error("[I4] No se pudo registrar el punto:", error);
        fijarTexto(porId("registro-hint"), error.message);
        actualizarBoton();
      });
  }

  function mostrarJustificacion() {
    mostrar(porId("justificacion-bloque"), true);
    mostrar(porId("btn-no-puede-acceder"), false);
    fijarTexto(porId("justificacion-estado"), "");
    var motivo = porId("justificacion-motivo");
    if (motivo) motivo.disabled = false;
    var detalle = porId("justificacion-detalle");
    if (detalle) {
      detalle.disabled = false;
      detalle.value = "";
    }
    var guardar = porId("btn-guardar-justificacion");
    if (guardar) guardar.disabled = false;
  }

  function cancelarJustificacion() {
    mostrar(porId("justificacion-bloque"), false);
    mostrar(porId("btn-no-puede-acceder"), true);
    fijarTexto(porId("justificacion-estado"), "");
  }

  function guardarJustificacion() {
    if (!puntoActual || !registroAbierto) return;

    var motivo = porId("justificacion-motivo");
    var detalle = porId("justificacion-detalle");
    var textoMotivo = motivo && esTexto(motivo.value) ? motivo.value : "";
    var textoDetalle = detalle && esTexto(detalle.value) ? detalle.value.trim() : "";

    if (!textoMotivo) {
      fijarTexto(porId("justificacion-estado"), "Selecciona el motivo de la omisión.");
      return;
    }

    var justificacion = textoDetalle
      ? textoMotivo + " — " + textoDetalle
      : textoMotivo;

    var boton = porId("btn-guardar-justificacion");
    if (boton) boton.disabled = true;

    global.RondinEngine.cerrarPunto({
      omitido: true,
      justificacion: justificacion,
      respuestasChecklist: [],
      metodoValidacion: null,
      coordenadas: null,
    })
      .then(function (registro) {
        mensajeExito = "Omitido con justificación: " + justificacion;
        cancelarJustificacion();
        cargarPunto();
        emitir("punto:omitido", { registro: registro });
      })
      .catch(function (error) {
        console.error("[I4] No se pudo guardar la justificación:", error);
        fijarTexto(porId("justificacion-estado"), error.message);
        if (boton) boton.disabled = false;
      });
  }

  // -------------------------------------------------------------- Wiring

  function enlazar(id, manejador) {
    var elemento = porId(id);
    if (!elemento) return;
    elemento.addEventListener("click", manejador);
  }

  function iniciar() {
    var lista = porId("checklist-lista");
    if (lista) {
      lista.addEventListener("click", manejarChecklist);
    }

    enlazar("btn-validar-geocerca", validarGeocerca);
    enlazar("btn-planb-verificar", verificarPlanB);
    enlazar("btn-registrar-punto", registrarPunto);
    enlazar("btn-no-puede-acceder", mostrarJustificacion);
    enlazar("btn-guardar-justificacion", guardarJustificacion);
    enlazar("btn-cancelar-justificacion", cancelarJustificacion);
    enlazar("btn-ir-ticket", irATicket);

    // Enter dentro de los campos del Plan B / justificación.
    var codigoPlanb = porId("planb-codigo");
    if (codigoPlanb) {
      codigoPlanb.addEventListener("keydown", function (evento) {
        if (evento.key === "Enter") {
          evento.preventDefault();
          verificarPlanB();
        }
      });
    }

    var detalleJustificacion = porId("justificacion-detalle");
    if (detalleJustificacion) {
      detalleJustificacion.addEventListener("keydown", function (evento) {
        if (evento.key === "Enter") {
          evento.preventDefault();
          guardarJustificacion();
        }
      });
    }

    global.addEventListener("vista:cambiada", function (evento) {
      var detalle = evento && evento.detail;
      if (detalle && detalle.vista === "vista-punto") {
        cargarPunto();
      }
    });

    global.addEventListener("rondin:iniciado", function () {
      if (global.AppUI && typeof global.AppUI.obtenerVistaActual === "function") {
        if (global.AppUI.obtenerVistaActual() === "vista-punto") cargarPunto();
      }
    });

    global.addEventListener("rondin:descartado", limpiar);

    // Al crear el ticket se libera el bloqueo de RN-05.
    global.addEventListener("ticket:creado", function () {
      if (global.AppUI && typeof global.AppUI.obtenerVistaActual === "function") {
        if (global.AppUI.obtenerVistaActual() === "vista-punto") cargarPunto();
      }
    });

    global.addEventListener("catalogos:listos", function () {
      if (global.AppUI && typeof global.AppUI.obtenerVistaActual === "function") {
        if (global.AppUI.obtenerVistaActual() === "vista-punto") cargarPunto();
      }
    });
  }

  global.PuntoUI = {
    cargarPunto: cargarPunto,
    validarGeocerca: validarGeocerca,
    registrarPunto: registrarPunto,
    obtenerPuntoActual: function () {
      return puntoActual;
    },
    obtenerRespuestas: function () {
      return respuestas.slice();
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})(window);
