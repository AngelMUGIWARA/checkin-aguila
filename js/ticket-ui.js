/*
 * ticket-ui.js
 * Orden de mantenimiento con evidencia fotográfica.
 * Integrante 4 (Fase 5): RN-05 y RN-06.
 *
 * Responsabilidades:
 * - Detectar los registros de rondín con al menos un ítem en "falla" que aún
 *   no tienen ticket (1 ticket por punto registrado, RN-05).
 * - Agrupar las fallas del checklist en descripcionFalla.
 * - Exigir la fotografía antes de habilitar "Crear ticket" (RN-05).
 * - Guardar el dataUrl comprimido por I3 (800 px / JPEG 0.7, RN-06) en
 *   evidenciaFotoBase64 y encolar el ticket en ordenes_mantenimiento.
 *
 * Eventos escuchados:
 * - "evidencia:capturada" (I3) -> {blob, dataUrl, ancho, alto, bytes, calidad}
 * - "punto:registrado"         -> abre la vista Ticket si hubo fallas
 * - "vista:cambiada", "catalogos:listos", "outbox:actualizado"
 *
 * Eventos emitidos:
 * - "ticket:creado" -> {ticket}
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías y sin async/await.
 * - No reimplementa IndexedDB (usa db-helper.js) ni la cámara
 *   (usa camera-helper.js a través de sync-ui.js).
 * - Todas las consultas al DOM son null-safe (patrón de I3).
 */

(function (global) {
  "use strict";

  var PRIORIDADES = ["baja", "media", "critica"];
  var PRIORIDAD_POR_DEFECTO = "media";

  var pendientes = []; // [{registro, punto, fallas[]}]
  var folioSeleccionado = null; // folioRondin del registro con falla elegido
  var evidencia = null; // {dataUrl, ancho, alto, bytes, calidad}
  var creacionEnCurso = false;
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

  function crearError(codigo, mensaje) {
    var error = new Error(mensaje);
    error.codigo = codigo;
    return error;
  }

  function emitir(tipo, detalle) {
    global.dispatchEvent(new CustomEvent(tipo, { detail: detalle || {} }));
  }

  function horaLocal(timestamp) {
    if (typeof timestamp !== "number" || !isFinite(timestamp)) return "—";
    return new Date(timestamp).toLocaleTimeString();
  }

  // ------------------------------------------------------------ Datos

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

  function catalogoPuntos() {
    if (global.AppUI && typeof global.AppUI.obtenerCatalogos === "function") {
      return global.AppUI.obtenerCatalogos().puntos || [];
    }
    return [];
  }

  function buscarPunto(idPunto) {
    var puntos = catalogoPuntos();
    for (var i = 0; i < puntos.length; i++) {
      if (puntos[i] && puntos[i].idPunto === idPunto) return puntos[i];
    }
    return null;
  }

  /*
   * Textos de los ítems marcados como "falla". respuestasChecklist solo guarda
   * la respuesta por índice; el texto sale del catálogo del punto.
   */
  function fallasDeRegistro(registro, punto) {
    var respuestas = Array.isArray(registro.respuestasChecklist)
      ? registro.respuestasChecklist
      : [];
    var items = punto && Array.isArray(punto.checklistItems) ? punto.checklistItems : [];
    var fallas = [];

    for (var i = 0; i < respuestas.length; i++) {
      if (respuestas[i] === "falla") {
        fallas.push(esTexto(items[i]) ? items[i] : "Ítem " + (i + 1));
      }
    }
    return fallas;
  }

  function construirDescripcion(pendiente) {
    var punto = pendiente.punto;
    var nombre = punto && esTexto(punto.nombrePunto) ? punto.nombrePunto : pendiente.registro.idPunto;
    var zona = punto && esTexto(punto.codigoZona) ? " (" + punto.codigoZona + ")" : "";

    return (
      nombre +
      zona +
      " · " +
      pendiente.fallas.length +
      " falla(s): " +
      pendiente.fallas.join("; ")
    );
  }

  /*
   * RN-05: registros de rondín con al menos una falla que todavía no tienen
   * ticket. El vínculo es folioRondinOrigen -> folioRondin (1 ticket por punto
   * registrado). Ordenados del más antiguo al más reciente.
   */
  function listarPendientes() {
    return Promise.all([listarRondinesSeguro(), listarTicketsSeguro()]).then(function (listas) {
      var conTicket = {};
      listas[1].forEach(function (ticket) {
        if (ticket && esTexto(ticket.folioRondinOrigen)) {
          conTicket[ticket.folioRondinOrigen] = true;
        }
      });

      var resultado = [];
      listas[0].forEach(function (registro) {
        if (!registro || registro.omitido === true) return;
        if (!esTexto(registro.folioRondin) || conTicket[registro.folioRondin]) return;

        var punto = buscarPunto(registro.idPunto);
        var fallas = fallasDeRegistro(registro, punto);
        if (fallas.length === 0) return;

        resultado.push({ registro: registro, punto: punto, fallas: fallas });
      });

      resultado.sort(function (a, b) {
        return (a.registro.timestampCierre || 0) - (b.registro.timestampCierre || 0);
      });

      return resultado;
    });
  }

  function pendienteSeleccionado() {
    for (var i = 0; i < pendientes.length; i++) {
      if (pendientes[i].registro.folioRondin === folioSeleccionado) return pendientes[i];
    }
    return null;
  }

  function prioridadElegida() {
    var select = porId("ticket-prioridad");
    var valor = select && esTexto(select.value) ? select.value : PRIORIDAD_POR_DEFECTO;
    return PRIORIDADES.indexOf(valor) !== -1 ? valor : PRIORIDAD_POR_DEFECTO;
  }

  // ------------------------------------------------------------ Pintura

  function actualizarBoton() {
    var boton = porId("btn-ticket-crear");
    var hayPendiente = !!pendienteSeleccionado();
    var hayFoto = !!(evidencia && esTexto(evidencia.dataUrl));

    if (boton) {
      boton.disabled = creacionEnCurso || !hayPendiente || !hayFoto;
      boton.textContent = creacionEnCurso ? "Guardando…" : "Crear ticket";
    }

    var pista = "";
    if (hayPendiente && !hayFoto) {
      pista = "RN-05: captura 1 fotografía de evidencia para crear el ticket.";
    }
    if (!creacionEnCurso) fijarTexto(porId("ticket-hint"), pista);
  }

  function pintarEvidencia() {
    var estado = porId("ticket-evidencia");
    if (!estado) return;

    if (evidencia && esTexto(evidencia.dataUrl)) {
      estado.className = "dato-mono ticket-evidencia-ok";
      fijarTexto(
        estado,
        "Foto lista · " +
          (evidencia.ancho || "?") +
          "×" +
          (evidencia.alto || "?") +
          " px · " +
          Math.round((evidencia.bytes || 0) / 1024) +
          " KB · JPEG " +
          (evidencia.calidad || 0.7),
      );
    } else {
      estado.className = "dato-mono";
      fijarTexto(estado, "Sin fotografía. Usa la cámara o un archivo (se comprime a 800 px).");
    }
  }

  function pintarFallas(pendiente) {
    var lista = porId("ticket-fallas");
    vaciar(lista);
    if (!lista || !pendiente) return;

    pendiente.fallas.forEach(function (texto) {
      var li = document.createElement("li");
      li.textContent = texto;
      lista.appendChild(li);
    });
  }

  function pintarSelector() {
    var select = porId("ticket-punto");
    if (!select) return;

    vaciar(select);
    pendientes.forEach(function (pendiente) {
      var opcion = document.createElement("option");
      var punto = pendiente.punto;
      opcion.value = pendiente.registro.folioRondin;
      opcion.textContent =
        (punto && esTexto(punto.nombrePunto) ? punto.nombrePunto : pendiente.registro.idPunto) +
        " · " +
        pendiente.fallas.length +
        " falla(s) · " +
        horaLocal(pendiente.registro.timestampCierre);
      select.appendChild(opcion);
    });
    select.value = folioSeleccionado || "";
    select.disabled = pendientes.length <= 1;
  }

  function pintarExito() {
    var elemento = porId("ticket-exito");
    if (elemento && mensajeExito) {
      fijarTexto(elemento, mensajeExito);
      mostrar(elemento, true);
    } else {
      mostrar(elemento, false);
    }
  }

  function pintarFormulario() {
    var hayPendientes = pendientes.length > 0;

    mostrar(porId("ticket-vacio"), !hayPendientes);
    mostrar(porId("ticket-trabajo"), hayPendientes);
    pintarExito();

    if (!hayPendientes) {
      folioSeleccionado = null;
      actualizarBoton();
      return;
    }

    // Se conserva la selección si sigue pendiente; si no, el más antiguo.
    if (!pendienteSeleccionado()) {
      folioSeleccionado = pendientes[0].registro.folioRondin;
      evidencia = null;
    }

    var pendiente = pendienteSeleccionado();
    pintarSelector();
    pintarFallas(pendiente);
    fijarTexto(
      porId("ticket-origen"),
      "Origen " + pendiente.registro.folioRondin + " · " + pendientes.length + " ticket(s) por crear",
    );
    pintarEvidencia();
    actualizarBoton();
  }

  function construirItemTicket(ticket) {
    var item = document.createElement("li");
    item.className = "outbox-item ticket-item";

    if (esTexto(ticket.evidenciaFotoBase64)) {
      var miniatura = document.createElement("img");
      miniatura.className = "ticket-miniatura";
      miniatura.alt = "Evidencia " + ticket.folioTicket;
      miniatura.src = ticket.evidenciaFotoBase64;
      item.appendChild(miniatura);
    }

    var cuerpo = document.createElement("div");
    cuerpo.className = "ticket-cuerpo";

    var cabecera = document.createElement("div");
    cabecera.className = "outbox-cabecera";

    var folio = document.createElement("span");
    folio.className = "dato-mono";
    folio.textContent = ticket.folioTicket || "sin folio";

    var prioridad = document.createElement("span");
    prioridad.className = "badge " + (ticket.prioridad || "media");
    prioridad.textContent = ticket.prioridad || "media";

    cabecera.appendChild(folio);
    cabecera.appendChild(prioridad);

    var descripcion = document.createElement("p");
    descripcion.className = "texto-secundario";
    descripcion.textContent = ticket.descripcionFalla || "";

    var detalle = document.createElement("p");
    detalle.className = "dato-mono";
    detalle.textContent =
      (ticket.estatusAtencion || "abierto") +
      " · sync " +
      (ticket.estado || "pendiente") +
      " · " +
      horaLocal(ticket.timestampCreacion);

    cuerpo.appendChild(cabecera);
    cuerpo.appendChild(descripcion);
    cuerpo.appendChild(detalle);
    item.appendChild(cuerpo);

    return item;
  }

  function pintarLista(tickets) {
    var lista = porId("ticket-lista");
    if (!lista) return;

    vaciar(lista);
    var ordenados = tickets.slice().sort(function (a, b) {
      return (b.fechaCreacion || 0) - (a.fechaCreacion || 0);
    });

    mostrar(porId("ticket-lista-vacia"), ordenados.length === 0);
    ordenados.forEach(function (ticket) {
      lista.appendChild(construirItemTicket(ticket));
    });
  }

  function refrescar() {
    return Promise.all([listarPendientes(), listarTicketsSeguro()])
      .then(function (resultado) {
        pendientes = resultado[0];
        pintarFormulario();
        pintarLista(resultado[1]);
        return pendientes;
      })
      .catch(function (error) {
        console.error("[I4] No fue posible pintar los tickets:", error);
        return [];
      });
  }

  // ------------------------------------------------------------ Creación

  function crearTicket() {
    if (creacionEnCurso) {
      return Promise.reject(crearError("EN_CURSO", "Ya se está guardando un ticket."));
    }

    var pendiente = pendienteSeleccionado();
    if (!pendiente) {
      return Promise.reject(
        crearError("SIN_FALLAS", "No hay hallazgos con falla pendientes de ticket."),
      );
    }

    // RN-05: la fotografía es obligatoria antes de crear el ticket.
    if (!evidencia || !esTexto(evidencia.dataUrl)) {
      return Promise.reject(
        crearError("EVIDENCIA_REQUERIDA", "RN-05: captura la fotografía de evidencia antes de crear el ticket."),
      );
    }

    if (typeof agregarTicket !== "function") {
      return Promise.reject(crearError("SIN_DB", "db-helper.js no está disponible."));
    }

    var registro = pendiente.registro;
    var notas = porId("ticket-notas");
    var observaciones = notas && esTexto(notas.value) ? notas.value.trim() : "";
    var ahora = Date.now();

    var ticket = {
      folioTicket: "TK-" + ahora + "-" + registro.idPunto,
      folioRondinOrigen: registro.folioRondin,
      idSesionRondin: registro.idSesionRondin || null,
      idRuta: registro.idRuta || null,
      idPunto: registro.idPunto,
      idInspector: registro.idInspector || null,
      prioridad: prioridadElegida(),
      descripcionFalla: construirDescripcion(pendiente) + (observaciones ? " · Obs: " + observaciones : ""),
      fallas: pendiente.fallas.slice(),
      // RN-06: dataUrl ya comprimido por camera-helper (800 px / JPEG 0.7).
      evidenciaFotoBase64: evidencia.dataUrl,
      evidenciaMeta: {
        ancho: evidencia.ancho || null,
        alto: evidencia.alto || null,
        bytes: evidencia.bytes || null,
        calidad: evidencia.calidad || null,
      },
      estatusAtencion: "abierto",
      // RN-07: reloj del sistema, sin campo editable.
      timestampCreacion: ahora,
      // estado (estatus de sync) lo asigna db-helper: "pendiente" (contrato de I2).
    };

    creacionEnCurso = true;
    actualizarBoton();

    // Doble verificación contra IndexedDB: otra pestaña pudo crear el ticket.
    return listarTicketsSeguro()
      .then(function (tickets) {
        for (var i = 0; i < tickets.length; i++) {
          if (tickets[i] && tickets[i].folioRondinOrigen === registro.folioRondin) {
            throw crearError(
              "TICKET_YA_EXISTE",
              "El punto " + registro.idPunto + " ya tiene el ticket " + tickets[i].folioTicket + ".",
            );
          }
        }
        return agregarTicket(ticket);
      })
      .then(function (guardado) {
        creacionEnCurso = false;
        evidencia = null;
        folioSeleccionado = null;
        mensajeExito = "Ticket creado: " + guardado.folioTicket + " · prioridad " + guardado.prioridad;

        var notasFinal = porId("ticket-notas");
        if (notasFinal) notasFinal.value = "";
        var prioridad = porId("ticket-prioridad");
        if (prioridad) prioridad.value = PRIORIDAD_POR_DEFECTO;
        mostrar(porId("cam-preview"), false);

        emitir("ticket:creado", { ticket: guardado });

        if (global.RondinEngine && typeof global.RondinEngine.refrescar === "function") {
          global.RondinEngine.refrescar();
        }
        if (global.SyncUI && typeof global.SyncUI.sincronizarAhora === "function") {
          global.SyncUI.sincronizarAhora();
        }

        return refrescar().then(function () {
          return guardado;
        });
      })
      .catch(function (error) {
        creacionEnCurso = false;
        actualizarBoton();
        if (error && error.codigo === "TICKET_YA_EXISTE") refrescar();
        throw error;
      });
  }

  function manejarCrear() {
    mensajeExito = "";
    pintarExito();

    crearTicket().catch(function (error) {
      console.error("[I4] No se pudo crear el ticket:", error);
      fijarTexto(porId("ticket-hint"), error.message);
    });
  }

  function solicitarCaptura() {
    if (global.SyncUI && typeof global.SyncUI.mostrarAvisoCamara === "function") {
      global.SyncUI.mostrarAvisoCamara();
    }
    var aviso = porId("cam-aviso-permiso");
    if (aviso && typeof aviso.scrollIntoView === "function") {
      aviso.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function recibirEvidencia(evento) {
    var datos = evento && evento.detail;
    if (!datos || !esTexto(datos.dataUrl)) return;

    evidencia = {
      dataUrl: datos.dataUrl,
      ancho: datos.ancho,
      alto: datos.alto,
      bytes: datos.bytes,
      calidad: datos.calidad,
    };
    mensajeExito = "";
    pintarExito();
    pintarEvidencia();
    actualizarBoton();
  }

  function registroTieneFalla(registro) {
    return (
      !!registro &&
      registro.omitido !== true &&
      Array.isArray(registro.respuestasChecklist) &&
      registro.respuestasChecklist.indexOf("falla") !== -1
    );
  }

  // -------------------------------------------------------------- Wiring

  function enlazar(id, manejador) {
    var elemento = porId(id);
    if (!elemento) return;
    elemento.addEventListener("click", manejador);
  }

  function iniciar() {
    enlazar("btn-ticket-crear", manejarCrear);
    enlazar("btn-ticket-capturar", solicitarCaptura);

    var select = porId("ticket-punto");
    if (select) {
      select.addEventListener("change", function () {
        if (select.value !== folioSeleccionado) {
          // La foto pertenece al hallazgo elegido: al cambiar se descarta.
          folioSeleccionado = select.value;
          evidencia = null;
          mostrar(porId("cam-preview"), false);
        }
        pintarFormulario();
      });
    }

    global.addEventListener("evidencia:capturada", recibirEvidencia);

    // RN-05: un punto con falla despliega obligatoriamente la creación del ticket.
    global.addEventListener("punto:registrado", function (evento) {
      var registro = evento && evento.detail && evento.detail.registro;
      if (!registroTieneFalla(registro)) return;

      mensajeExito = "";
      folioSeleccionado = registro.folioRondin;
      evidencia = null;
      if (global.AppUI && typeof global.AppUI.navegarAVista === "function") {
        global.AppUI.navegarAVista("vista-ticket");
      } else {
        refrescar();
      }
    });

    global.addEventListener("vista:cambiada", function (evento) {
      var detalle = evento && evento.detail;
      if (detalle && detalle.vista === "vista-ticket") refrescar();
    });

    global.addEventListener("catalogos:listos", refrescar);
    global.addEventListener("outbox:actualizado", refrescar);

    refrescar();
  }

  global.TicketUI = {
    refrescar: refrescar,
    listarPendientes: listarPendientes,
    crearTicket: crearTicket,
    construirDescripcion: construirDescripcion,
    obtenerEvidencia: function () {
      return evidencia;
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})(window);
