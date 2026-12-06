/*
 * app-ui.js
 * Catálogos y navegación para CheckIn Águila.
 * Integrante 4 (Fase 2): precarga de catálogos y navegación entre las 5 vistas.
 *
 * Responsabilidades:
 * - Descargar data/*.json y guardarlos en IndexedDB (guardarRutas / guardarPuntos de I2).
 * - Poblar la vista de inicio (inspectores y rutas activas).
 * - Navegar entre las 5 vistas emitiendo el evento "vista:cambiada".
 *
 * Eventos emitidos:
 * - "catalogos:listos"  -> {rutas, puntos, inspectores}
 * - "vista:cambiada"    -> {vista}
 * - "rondin:solicitado" -> {idRuta, idInspector, nombreRuta, nombreInspector}
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías y sin async/await.
 * - No reimplementa IndexedDB (usa db-helper.js) ni registra el Service Worker.
 * - Todas las consultas al DOM son null-safe (patrón de I3).
 */

(function (global) {
  "use strict";

  var VISTAS = [
    "vista-inicio",
    "vista-punto",
    "vista-ticket",
    "vista-outbox",
    "vista-tablero",
  ];

  var FUENTES_CATALOGO = {
    rutas: "./data/rutas.json",
    puntos: "./data/puntos.json",
    inspectores: "./data/inspectores.json",
  };

  var catalogos = { rutas: [], puntos: [], inspectores: [] };
  var catalogosCargados = false;
  var vistaActual = "vista-inicio";
  var inicioListo = false;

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

  function normalizarLista(valor) {
    return Array.isArray(valor) ? valor : [];
  }

  function esTexto(valor) {
    return typeof valor === "string" && valor.trim() !== "";
  }

  // db-helper.js se carga como <script> clásico: sus funciones son globales.
  function hayDbHelper() {
    return (
      typeof guardarRutas === "function" &&
      typeof guardarPuntos === "function" &&
      typeof listarRutas === "function" &&
      typeof listarPuntos === "function"
    );
  }

  // ------------------------------------------------------------- Catálogos

  function descargarJSON(ruta) {
    return fetch(ruta).then(function (respuesta) {
      if (!respuesta.ok) {
        throw new Error("HTTP " + respuesta.status + " al leer " + ruta);
      }
      return respuesta.json();
    });
  }

  /*
   * Respaldo cuando ni la red ni la caché del SW responden:
   * se leen los catálogos ya guardados en IndexedDB.
   * Inspectores no tienen store (el spec los asigna a Cache API).
   */
  function leerCatalogosDeIDB() {
    if (!hayDbHelper()) {
      return Promise.resolve({ rutas: [], puntos: [], inspectores: [] });
    }

    return Promise.all([listarRutas(), listarPuntos()])
      .then(function (listas) {
        return {
          rutas: normalizarLista(listas[0]),
          puntos: normalizarLista(listas[1]),
          inspectores: [],
        };
      })
      .catch(function (error) {
        console.error("[I4] No fue posible leer los catálogos locales:", error);
        return { rutas: [], puntos: [], inspectores: [] };
      });
  }

  function guardarCatalogos(rutas, puntos) {
    if (!hayDbHelper()) {
      return Promise.resolve();
    }

    // guardarRutas / guardarPuntos usan put(): re-ejecutarlos es idempotente.
    return guardarRutas(rutas).then(function () {
      return guardarPuntos(puntos);
    });
  }

  function cargarCatalogos() {
    return Promise.all([
      descargarJSON(FUENTES_CATALOGO.rutas),
      descargarJSON(FUENTES_CATALOGO.puntos),
      descargarJSON(FUENTES_CATALOGO.inspectores),
    ])
      .then(function (listas) {
        var rutas = normalizarLista(listas[0]);
        var puntos = normalizarLista(listas[1]);
        var inspectores = normalizarLista(listas[2]);

        return guardarCatalogos(rutas, puntos).then(function () {
          return { rutas: rutas, puntos: puntos, inspectores: inspectores };
        });
      })
      .catch(function (error) {
        console.warn(
          "[I4] Catálogos no disponibles por red/caché. Se usará IndexedDB.",
          error,
        );
        return leerCatalogosDeIDB();
      });
  }

  function aplicarCatalogos(nuevos) {
    catalogos = {
      rutas: normalizarLista(nuevos && nuevos.rutas),
      puntos: normalizarLista(nuevos && nuevos.puntos),
      inspectores: normalizarLista(nuevos && nuevos.inspectores),
    };
    catalogosCargados = true;

    pintarSelectores();

    global.dispatchEvent(
      new CustomEvent("catalogos:listos", { detail: obtenerCatalogos() }),
    );
  }

  function obtenerCatalogos() {
    return {
      rutas: catalogos.rutas.slice(),
      puntos: catalogos.puntos.slice(),
      inspectores: catalogos.inspectores.slice(),
    };
  }

  /*
   * Versión en promesa: resuelve con los catálogos en cuanto estén listos
   * (de inmediato si ya se cargaron). Siempre resuelve, aunque el resultado
   * venga vacío, para no dejar promesas colgadas.
   */
  function cuandoCatalogosListos() {
    if (catalogosCargados) {
      return Promise.resolve(obtenerCatalogos());
    }

    return new Promise(function (resolve) {
      global.addEventListener("catalogos:listos", function manejador() {
        resolve(obtenerCatalogos());
      }, { once: true });
    });
  }

  function recargarCatalogos() {
    return cargarCatalogos().then(aplicarCatalogos);
  }

  // ------------------------------------------------------- Vista de inicio

  function buscarPunto(idPunto) {
    for (var i = 0; i < catalogos.puntos.length; i++) {
      if (catalogos.puntos[i].idPunto === idPunto) {
        return catalogos.puntos[i];
      }
    }
    return null;
  }

  function buscarRuta(idRuta) {
    for (var i = 0; i < catalogos.rutas.length; i++) {
      if (catalogos.rutas[i].idRuta === idRuta) {
        return catalogos.rutas[i];
      }
    }
    return null;
  }

  function buscarInspector(idInspector) {
    for (var i = 0; i < catalogos.inspectores.length; i++) {
      if (catalogos.inspectores[i].idInspector === idInspector) {
        return catalogos.inspectores[i];
      }
    }
    return null;
  }

  function rutasActivas() {
    return catalogos.rutas.filter(function (ruta) {
      return ruta.activa === true;
    });
  }

  function agregarOpcion(select, valor, texto) {
    var opcion = document.createElement("option");
    opcion.value = valor;
    opcion.textContent = texto;
    select.appendChild(opcion);
  }

  function pintarSelectInspector() {
    var select = porId("sel-inspector");
    if (!select) return;

    var previo = select.value;
    vaciar(select);

    if (catalogos.inspectores.length === 0) {
      agregarOpcion(select, "", "Sin inspectores disponibles");
      select.disabled = true;
    } else {
      select.disabled = false;
      catalogos.inspectores.forEach(function (inspector) {
        var rol = esTexto(inspector.rol) ? inspector.rol : "sin rol";
        agregarOpcion(
          select,
          inspector.idInspector,
          inspector.nombreCompleto + " (" + rol + ")",
        );
      });
      if (previo && buscarInspector(previo)) {
        select.value = previo;
      }
    }
  }

  function pintarSelectRuta() {
    var select = porId("sel-ruta");
    if (!select) return;

    var previo = select.value;
    vaciar(select);

    var activas = rutasActivas();

    if (activas.length === 0) {
      agregarOpcion(select, "", "Sin rutas activas");
      select.disabled = true;
    } else {
      select.disabled = false;
      activas.forEach(function (ruta) {
        var turno = esTexto(ruta.turno) ? ruta.turno : "turno sin definir";
        agregarOpcion(select, ruta.idRuta, ruta.nombreRuta + " · " + turno);
      });
      if (previo && buscarRuta(previo)) {
        select.value = previo;
      }
    }
  }

  function pintarInspectorDetalle() {
    var inspector = buscarInspector(porId("sel-inspector") ? porId("sel-inspector").value : "");
    fijarTexto(
      porId("inspector-detalle"),
      inspector
        ? "Empleado " +
            (esTexto(inspector.numeroEmpleado) ? inspector.numeroEmpleado : "s/n") +
            (esTexto(inspector.rol) ? " · " + inspector.rol : "")
        : "",
    );
  }

  function pintarDetalleRuta() {
    var select = porId("sel-ruta");
    var ruta = select ? buscarRuta(select.value) : null;

    var detalle = porId("ruta-detalle");
    var lista = porId("ruta-puntos");
    var progreso = porId("ruta-progreso");

    if (!ruta) {
      fijarTexto(detalle, "");
      vaciar(lista);
      vaciar(progreso);
      return;
    }

    var puntosOrdenados = normalizarLista(ruta.puntosOrdenados);
    var tolerancia =
      ruta.toleranciaMinutos !== undefined && ruta.toleranciaMinutos !== null
        ? ruta.toleranciaMinutos + " min"
        : "s/n";

    fijarTexto(
      detalle,
      puntosOrdenados.length +
        " punto(s) · turno " +
        (esTexto(ruta.turno) ? ruta.turno : "sin definir") +
        " · tolerancia " +
        tolerancia,
    );

    vaciar(lista);
    if (lista) {
      if (puntosOrdenados.length === 0) {
        var liVacio = document.createElement("li");
        liVacio.textContent = "La ruta no tiene puntos definidos.";
        liVacio.className = "punto-sin-datos";
        lista.appendChild(liVacio);
      } else {
        puntosOrdenados.forEach(function (idPunto) {
          var punto = buscarPunto(idPunto);
          var li = document.createElement("li");
          if (punto) {
            li.textContent = punto.nombrePunto + " (" + punto.codigoZona + ")";
          } else {
            li.textContent = idPunto + " — sin datos en el catálogo";
            li.className = "punto-sin-datos";
          }
          lista.appendChild(li);
        });
      }
    }

    vaciar(progreso);
    if (progreso) {
      // Preview del avance real: en la Fase 4 cada span se marca .completado.
      puntosOrdenados.forEach(function () {
        progreso.appendChild(document.createElement("span"));
      });
    }
  }

  function actualizarEstadoBotonInicio() {
    var boton = porId("btn-iniciar-rondin");
    if (!boton) return;

    var selectInspector = porId("sel-inspector");
    var selectRuta = porId("sel-ruta");

    boton.disabled =
      !selectInspector ||
      !selectRuta ||
      !selectInspector.value ||
      !selectRuta.value;
  }

  function pintarSelectores() {
    pintarSelectInspector();
    pintarSelectRuta();
    pintarInspectorDetalle();
    pintarDetalleRuta();
    actualizarEstadoBotonInicio();
  }

  function iniciarRondin() {
    var selectInspector = porId("sel-inspector");
    var selectRuta = porId("sel-ruta");

    var inspector = selectInspector ? buscarInspector(selectInspector.value) : null;
    var ruta = selectRuta ? buscarRuta(selectRuta.value) : null;

    if (!inspector || !ruta) {
      fijarTexto(porId("inicio-mensaje"), "Selecciona un inspector y una ruta activa para comenzar.");
      return;
    }

    fijarTexto(porId("inicio-mensaje"), "");

    // La Fase 3 (rondin-engine) escucha este evento para crear la sesión.
    global.dispatchEvent(
      new CustomEvent("rondin:solicitado", {
        detail: {
          idRuta: ruta.idRuta,
          idInspector: inspector.idInspector,
          nombreRuta: ruta.nombreRuta,
          nombreInspector: inspector.nombreCompleto,
        },
      }),
    );

    navegarAVista("vista-punto");
  }

  // ---------------------------------------------------------- Navegación

  function navegarAVista(idVista) {
    if (VISTAS.indexOf(idVista) === -1) return;

    VISTAS.forEach(function (id) {
      var seccion = porId(id);
      if (seccion) {
        seccion.hidden = id !== idVista;
      }
    });

    vistaActual = idVista;
    pintarNavegacion();

    global.dispatchEvent(
      new CustomEvent("vista:cambiada", { detail: { vista: idVista } }),
    );
  }

  function pintarNavegacion() {
    var nav = porId("nav-vistas");
    if (!nav) return;

    var botones = nav.querySelectorAll("button[data-vista]");
    Array.prototype.forEach.call(botones, function (boton) {
      if (boton.getAttribute("data-vista") === vistaActual) {
        boton.setAttribute("aria-current", "true");
      } else {
        boton.removeAttribute("aria-current");
      }
    });
  }

  function obtenerVistaActual() {
    return vistaActual;
  }

  // -------------------------------------------------------------- Wiring

  function enlazar(id, manejador) {
    var elemento = porId(id);
    if (!elemento) return;
    elemento.addEventListener("click", manejador);
  }

  function iniciar() {
    if (inicioListo) return;
    inicioListo = true;

    var nav = porId("nav-vistas");
    if (nav) {
      nav.addEventListener("click", function (evento) {
        var objetivo = evento.target;
        var boton =
          objetivo && objetivo.closest ? objetivo.closest("button[data-vista]") : null;
        if (!boton || !nav.contains(boton)) return;
        navegarAVista(boton.getAttribute("data-vista"));
      });
    }

    var selectInspector = porId("sel-inspector");
    if (selectInspector) {
      selectInspector.addEventListener("change", function () {
        pintarInspectorDetalle();
        actualizarEstadoBotonInicio();
        fijarTexto(porId("inicio-mensaje"), "");
      });
    }

    var selectRuta = porId("sel-ruta");
    if (selectRuta) {
      selectRuta.addEventListener("change", function () {
        pintarDetalleRuta();
        actualizarEstadoBotonInicio();
        fijarTexto(porId("inicio-mensaje"), "");
      });
    }

    enlazar("btn-iniciar-rondin", iniciarRondin);

    pintarNavegacion();

    recargarCatalogos().catch(function (error) {
      console.error("[I4] No fue posible cargar los catálogos:", error);
      fijarTexto(
        porId("inicio-mensaje"),
        "No hay catálogos disponibles. Verifica la conexión y recarga.",
      );
    });
  }

  global.AppUI = {
    navegarAVista: navegarAVista,
    obtenerVistaActual: obtenerVistaActual,
    obtenerCatalogos: obtenerCatalogos, // síncrono
    cuandoCatalogosListos: cuandoCatalogosListos, // promesa
    recargarCatalogos: recargarCatalogos,
    rutasActivas: rutasActivas,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})(window);
