/*
 * tablero-ui.js
 * Tablero de supervisión: cumplimiento por turno e incidencias.
 * Integrante 4 (Fase 6).
 *
 * Responsabilidades:
 * - Calcular el cumplimiento de cada turno/ruta con los registros de
 *   outbox_rondines (registrados, omitidos y pendientes por sesión).
 * - Resumir los tickets de ordenes_mantenimiento por prioridad y listar las
 *   alertas críticas.
 * - Consultar la API simulada con Network First (estrategia del SW de I1:
 *   red -> caché dinámica FIFO 30 con TTL) y, si no hay red ni caché,
 *   seguir mostrando el tablero con los datos de IndexedDB.
 *
 * IndexedDB es la fuente de verdad de las métricas (funciona en Modo Avión);
 * la API solo informa el estado del servidor y de dónde salió la respuesta.
 *
 * Restricciones del proyecto:
 * - JavaScript Vanilla, sin librerías y sin async/await.
 * - No reimplementa IndexedDB (usa db-helper.js) ni el Service Worker.
 * - Todas las consultas al DOM son null-safe (patrón de I3).
 */

(function (global) {
  "use strict";

  // Interceptada por networkFirstEvolucionado() en sw.js (hostname jsonplaceholder).
  var URL_TABLERO = "https://jsonplaceholder.typicode.com/posts?_limit=10";
  // Una respuesta con x-sw-timestamp más vieja que esto vino de la caché del SW.
  var EDAD_MAX_RED_MS = 5000;
  var TURNOS = ["matutino", "vespertino", "nocturno"];
  var PRIORIDADES = ["critica", "media", "baja"];
  var MAX_ALERTAS = 5;

  var servidor = { fuente: "pendiente", registros: 0, edadMs: null, mensaje: "" };
  var consultaEnCurso = false;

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

  function crear(tag, clase, texto) {
    var elemento = document.createElement(tag);
    if (clase) elemento.className = clase;
    if (texto !== undefined) elemento.textContent = texto;
    return elemento;
  }

  function horaLocal(timestamp) {
    if (typeof timestamp !== "number" || !isFinite(timestamp)) return "—";
    return new Date(timestamp).toLocaleTimeString();
  }

  function porcentaje(parte, total) {
    if (!total) return null;
    return Math.round((parte / total) * 100);
  }

  function mismoDia(a, b) {
    var x = new Date(a);
    var y = new Date(b);
    return (
      x.getFullYear() === y.getFullYear() &&
      x.getMonth() === y.getMonth() &&
      x.getDate() === y.getDate()
    );
  }

  function capitalizar(texto) {
    return texto ? texto.charAt(0).toUpperCase() + texto.slice(1) : "";
  }

  // ------------------------------------------------------------ Datos locales

  function listarSeguro(nombreFuncion) {
    var fn = global[nombreFuncion];
    if (typeof fn !== "function") return Promise.resolve([]);
    return fn().catch(function (error) {
      console.error("[I4] Tablero: no fue posible leer " + nombreFuncion + ":", error);
      return [];
    });
  }

  function leerLocal() {
    var catalogos =
      global.AppUI && typeof global.AppUI.obtenerCatalogos === "function"
        ? global.AppUI.obtenerCatalogos()
        : { rutas: [], puntos: [] };
    var sesion =
      global.RondinEngine && typeof global.RondinEngine.obtenerSesion === "function"
        ? global.RondinEngine.obtenerSesion()
        : null;

    return Promise.all([listarSeguro("listarRondines"), listarSeguro("listarTickets")]).then(
      function (listas) {
        return {
          rutas: catalogos.rutas || [],
          puntos: catalogos.puntos || [],
          rondines: listas[0],
          tickets: listas[1],
          sesionActiva: sesion,
        };
      },
    );
  }

  // ------------------------------------------------------------ Cálculo

  function buscarPor(lista, clave, valor) {
    for (var i = 0; i < lista.length; i++) {
      if (lista[i] && lista[i][clave] === valor) return lista[i];
    }
    return null;
  }

  /*
   * Función pura: recibe los datos crudos y devuelve las métricas.
   * periodo: "hoy" (registros cerrados hoy) o "todo".
   */
  function calcularTablero(datos, periodo, ahora) {
    var rutas = datos.rutas || [];
    var puntos = datos.puntos || [];
    var momento = typeof ahora === "number" ? ahora : Date.now();

    function enPeriodo(timestamp) {
      if (periodo !== "hoy") return true;
      return typeof timestamp === "number" && mismoDia(timestamp, momento);
    }

    var rondines = (datos.rondines || []).filter(function (r) {
      return r && enPeriodo(r.timestampCierre);
    });
    var tickets = (datos.tickets || []).filter(function (t) {
      return t && enPeriodo(t.timestampCreacion || t.fechaCreacion);
    });

    // Sesiones: cada idSesionRondin es una ejecución de una ruta.
    var sesiones = {};
    rondines.forEach(function (r) {
      var id = esTexto(r.idSesionRondin) ? r.idSesionRondin : "sin-sesion-" + r.idRuta;
      if (!sesiones[id]) {
        sesiones[id] = { idSesion: id, idRuta: r.idRuta, registrados: {}, omitidos: {}, ultimoCierre: 0, enCurso: false };
      }
      var s = sesiones[id];
      if (r.omitido === true) s.omitidos[r.idPunto] = true;
      else s.registrados[r.idPunto] = true;
      if (r.timestampCierre > s.ultimoCierre) s.ultimoCierre = r.timestampCierre;
    });

    // La sesión en curso cuenta aunque todavía no tenga registros.
    var activa = datos.sesionActiva;
    if (activa && esTexto(activa.idSesionRondin)) {
      if (!sesiones[activa.idSesionRondin]) {
        sesiones[activa.idSesionRondin] = {
          idSesion: activa.idSesionRondin, idRuta: activa.idRuta,
          registrados: {}, omitidos: {}, ultimoCierre: activa.inicioSesion || momento, enCurso: true,
        };
      } else {
        sesiones[activa.idSesionRondin].enCurso = true;
      }
    }

    var resumenSesiones = Object.keys(sesiones).map(function (id) {
      var s = sesiones[id];
      var ruta = buscarPor(rutas, "idRuta", s.idRuta);
      var esperados = ruta && Array.isArray(ruta.puntosOrdenados) ? ruta.puntosOrdenados.length : 0;
      var registrados = Object.keys(s.registrados).length;
      var omitidos = Object.keys(s.omitidos).length;
      return {
        idSesion: id,
        idRuta: s.idRuta,
        turno: ruta && esTexto(ruta.turno) ? ruta.turno : "sin turno",
        esperados: esperados,
        registrados: registrados,
        omitidos: omitidos,
        pendientes: Math.max(0, esperados - registrados - omitidos),
        ultimoCierre: s.ultimoCierre,
        enCurso: s.enCurso,
      };
    });

    // Turnos: solo los que tienen rutas en el catálogo (orden fijo).
    var turnos = [];
    var turnosConRutas = TURNOS.concat(
      rutas
        .map(function (r) { return r.turno; })
        .filter(function (t, i, arr) { return esTexto(t) && TURNOS.indexOf(t) === -1 && arr.indexOf(t) === i; }),
    );

    turnosConRutas.forEach(function (turno) {
      var rutasTurno = rutas.filter(function (r) { return r.turno === turno; });
      if (rutasTurno.length === 0) return;

      var total = { esperados: 0, registrados: 0, omitidos: 0, pendientes: 0, sesiones: 0 };
      var detalleRutas = rutasTurno.map(function (ruta) {
        var propias = resumenSesiones
          .filter(function (s) { return s.idRuta === ruta.idRuta; })
          .sort(function (a, b) { return b.ultimoCierre - a.ultimoCierre; });

        propias.forEach(function (s) {
          total.esperados += s.esperados;
          total.registrados += s.registrados;
          total.omitidos += s.omitidos;
          total.pendientes += s.pendientes;
          total.sesiones++;
        });

        return {
          idRuta: ruta.idRuta,
          nombreRuta: ruta.nombreRuta || ruta.idRuta,
          activa: ruta.activa === true,
          sesiones: propias.length,
          ultima: propias[0] || null,
        };
      });

      turnos.push({
        turno: turno,
        esperados: total.esperados,
        registrados: total.registrados,
        omitidos: total.omitidos,
        pendientes: total.pendientes,
        sesiones: total.sesiones,
        porcentaje: porcentaje(total.registrados, total.esperados),
        rutas: detalleRutas,
      });
    });

    // Fallas del checklist (RN-04 / RN-05).
    var fallas = 0;
    rondines.forEach(function (r) {
      (Array.isArray(r.respuestasChecklist) ? r.respuestasChecklist : []).forEach(function (resp) {
        if (resp === "falla") fallas++;
      });
    });

    var prioridades = { critica: 0, media: 0, baja: 0 };
    var abiertos = 0;
    tickets.forEach(function (t) {
      if (Object.prototype.hasOwnProperty.call(prioridades, t.prioridad)) prioridades[t.prioridad]++;
      if (!esTexto(t.estatusAtencion) || t.estatusAtencion === "abierto") abiertos++;
    });

    var alertas = tickets
      .filter(function (t) { return t.prioridad === "critica"; })
      .sort(function (a, b) {
        return (b.timestampCreacion || b.fechaCreacion || 0) - (a.timestampCreacion || a.fechaCreacion || 0);
      })
      .slice(0, MAX_ALERTAS)
      .map(function (t) {
        var punto = buscarPor(puntos, "idPunto", t.idPunto);
        return {
          folioTicket: t.folioTicket,
          idPunto: t.idPunto,
          nombrePunto: punto && esTexto(punto.nombrePunto) ? punto.nombrePunto : t.idPunto,
          descripcionFalla: t.descripcionFalla || "",
          timestamp: t.timestampCreacion || t.fechaCreacion || null,
          estado: t.estado || "pendiente",
        };
      });

    var totales = turnos.reduce(
      function (acc, t) {
        acc.esperados += t.esperados;
        acc.registrados += t.registrados;
        acc.omitidos += t.omitidos;
        acc.pendientes += t.pendientes;
        return acc;
      },
      { esperados: 0, registrados: 0, omitidos: 0, pendientes: 0 },
    );

    var pendientesSync =
      rondines.filter(function (r) { return r.estado === "pendiente"; }).length +
      tickets.filter(function (t) { return t.estado === "pendiente"; }).length;

    return {
      periodo: periodo === "hoy" ? "hoy" : "todo",
      cumplimiento: porcentaje(totales.registrados, totales.esperados),
      registrados: totales.registrados,
      omitidos: totales.omitidos,
      pendientes: totales.pendientes,
      esperados: totales.esperados,
      fallas: fallas,
      tickets: tickets.length,
      ticketsAbiertos: abiertos,
      prioridades: prioridades,
      pendientesSync: pendientesSync,
      turnos: turnos,
      alertas: alertas,
    };
  }

  // ------------------------------------------------------------ Network First

  /*
   * La petición GET pasa por networkFirstEvolucionado() del SW:
   * red OK -> respuesta fresca (y copia en caché dinámica FIFO 30);
   * sin red -> copia en caché si su x-sw-timestamp sigue dentro del TTL;
   * sin red ni caché -> el SW responde {error: true} y el tablero sigue
   * solo con IndexedDB. Sin SW, un fallo de red cae al .catch().
   */
  function consultarServidor() {
    if (typeof global.fetch !== "function") {
      return Promise.resolve({ fuente: "local", registros: 0, edadMs: null, mensaje: "fetch no disponible" });
    }

    return global
      .fetch(URL_TABLERO)
      .then(function (respuesta) {
        if (!respuesta || !respuesta.ok) {
          throw new Error("HTTP " + (respuesta ? respuesta.status : "sin respuesta"));
        }
        var marca = respuesta.headers && respuesta.headers.get ? respuesta.headers.get("x-sw-timestamp") : null;
        return respuesta.json().then(function (datos) {
          if (datos && datos.error === true) {
            return { fuente: "local", registros: 0, edadMs: null, mensaje: datos.mensaje || "" };
          }
          var edad = marca ? Date.now() - parseInt(marca, 10) : null;
          return {
            fuente: edad !== null && edad > EDAD_MAX_RED_MS ? "cache" : "red",
            registros: Array.isArray(datos) ? datos.length : 0,
            edadMs: edad,
            mensaje: "",
          };
        });
      })
      .catch(function (error) {
        return {
          fuente: "local",
          registros: 0,
          edadMs: null,
          mensaje: (error && error.message) || "Sin conexión",
        };
      });
  }

  // ------------------------------------------------------------ Pintura

  function textoFuente(estado) {
    if (estado.fuente === "red") {
      return "Servidor en línea (Network First): " + estado.registros + " registro(s) remotos.";
    }
    if (estado.fuente === "cache") {
      var minutos = Math.round((estado.edadMs || 0) / 60000);
      return "Sin red: respaldo de la caché del Service Worker (hace " + minutos + " min).";
    }
    if (estado.fuente === "pendiente") return "Consultando el servidor…";
    return "Sin red ni caché vigente: el tablero usa solo los datos locales (IndexedDB).";
  }

  function pintarFuente() {
    var badge = porId("tablero-fuente-badge");
    if (badge) {
      var etiquetas = { red: "Red", cache: "Caché", local: "Local", pendiente: "…" };
      var clases = { red: "sincronizado", cache: "pendiente", local: "pendiente", pendiente: "pendiente" };
      badge.className = "badge " + (clases[servidor.fuente] || "pendiente");
      badge.textContent = etiquetas[servidor.fuente] || "Local";
    }
    fijarTexto(porId("tablero-fuente"), textoFuente(servidor));
  }

  function crearBarra(valor, etiqueta) {
    var barra = crear("div", "tablero-barra");
    var relleno = crear("span");
    var pct = typeof valor === "number" ? Math.max(0, Math.min(100, valor)) : 0;
    relleno.style.width = pct + "%";
    barra.setAttribute("role", "progressbar");
    barra.setAttribute("aria-valuemin", "0");
    barra.setAttribute("aria-valuemax", "100");
    barra.setAttribute("aria-valuenow", String(pct));
    barra.setAttribute("aria-label", etiqueta);
    barra.appendChild(relleno);
    return barra;
  }

  function crearKpi(valor, etiqueta, clase) {
    var tile = crear("div", "tablero-kpi" + (clase ? " " + clase : ""));
    tile.appendChild(crear("p", "tablero-kpi-valor", String(valor)));
    tile.appendChild(crear("p", "tablero-kpi-etiqueta", etiqueta));
    return tile;
  }

  function pintarKpis(m) {
    var contenedor = porId("tablero-kpis");
    if (!contenedor) return;
    vaciar(contenedor);
    contenedor.appendChild(crearKpi(m.cumplimiento === null ? "—" : m.cumplimiento + "%", "Cumplimiento"));
    contenedor.appendChild(crearKpi(m.registrados + "/" + m.esperados, "Puntos registrados"));
    contenedor.appendChild(crearKpi(m.omitidos, "Omitidos (RN-03)"));
    contenedor.appendChild(crearKpi(m.fallas, "Fallas detectadas"));
    contenedor.appendChild(crearKpi(m.ticketsAbiertos, "Tickets abiertos"));
    contenedor.appendChild(
      crearKpi(m.prioridades.critica, "Tickets críticos", m.prioridades.critica > 0 ? "alerta" : ""),
    );
    contenedor.appendChild(crearKpi(m.pendientesSync, "Pendientes de sync"));
  }

  function textoSesion(s) {
    if (!s) return "Sin rondines en el periodo.";
    return (
      (s.enCurso ? "En curso · " : "Última · ") +
      s.registrados + "/" + s.esperados + " registrados · " +
      s.omitidos + " omitido(s) · " +
      s.pendientes + " pendiente(s)" +
      (s.ultimoCierre ? " · " + horaLocal(s.ultimoCierre) : "")
    );
  }

  function pintarTurnos(m) {
    var contenedor = porId("tablero-turnos");
    if (!contenedor) return;
    vaciar(contenedor);

    if (m.turnos.length === 0) {
      contenedor.appendChild(crear("p", "texto-secundario", "No hay rutas en el catálogo."));
      return;
    }

    m.turnos.forEach(function (t) {
      var bloque = crear("div", "tablero-turno");

      var cabecera = crear("div", "outbox-cabecera");
      cabecera.appendChild(crear("span", "tablero-turno-nombre", capitalizar(t.turno)));
      cabecera.appendChild(crear("span", "dato-mono", t.porcentaje === null ? "sin datos" : t.porcentaje + "%"));
      bloque.appendChild(cabecera);
      bloque.appendChild(crearBarra(t.porcentaje, "Cumplimiento turno " + t.turno));

      bloque.appendChild(
        crear(
          "p",
          "dato-mono",
          t.registrados + " registrados · " + t.omitidos + " omitidos · " +
            t.pendientes + " pendientes · " + t.sesiones + " sesión(es)",
        ),
      );

      t.rutas.forEach(function (r) {
        var fila = crear("div", "tablero-ruta");
        fila.appendChild(
          crear("p", "texto-secundario", r.idRuta + " · " + r.nombreRuta + (r.activa ? "" : " (inactiva)")),
        );
        fila.appendChild(crear("p", "dato-mono", textoSesion(r.ultima)));
        bloque.appendChild(fila);
      });

      contenedor.appendChild(bloque);
    });
  }

  function pintarPrioridades(m) {
    var contenedor = porId("tablero-prioridades");
    if (!contenedor) return;
    vaciar(contenedor);

    var maximo = Math.max(1, m.prioridades.critica, m.prioridades.media, m.prioridades.baja);
    PRIORIDADES.forEach(function (p) {
      var fila = crear("div", "tablero-prioridad");
      fila.appendChild(crear("span", "badge " + p, p));
      fila.appendChild(crearBarra(porcentaje(m.prioridades[p], maximo), "Tickets " + p));
      fila.appendChild(crear("span", "dato-mono", String(m.prioridades[p])));
      contenedor.appendChild(fila);
    });
  }

  function pintarAlertas(m) {
    var lista = porId("tablero-alertas");
    if (!lista) return;
    vaciar(lista);
    mostrar(porId("tablero-alertas-vacio"), m.alertas.length === 0);

    m.alertas.forEach(function (a) {
      var item = crear("li", "outbox-item");
      var cabecera = crear("div", "outbox-cabecera");
      cabecera.appendChild(crear("span", "dato-mono", a.folioTicket));
      cabecera.appendChild(crear("span", "badge " + a.estado, a.estado));
      item.appendChild(cabecera);
      item.appendChild(crear("p", "texto-secundario", a.nombrePunto + " · " + horaLocal(a.timestamp)));
      item.appendChild(crear("p", "dato-mono", a.descripcionFalla));
      lista.appendChild(item);
    });
  }

  function periodoElegido() {
    var select = porId("tablero-periodo");
    return select && select.value === "todo" ? "todo" : "hoy";
  }

  function pintar(datos) {
    var metricas = calcularTablero(datos, periodoElegido(), Date.now());
    pintarKpis(metricas);
    pintarTurnos(metricas);
    pintarPrioridades(metricas);
    pintarAlertas(metricas);
    fijarTexto(porId("tablero-actualizado"), "Actualizado " + horaLocal(Date.now()));
    return metricas;
  }

  /*
   * conServidor = true: Network First a la API + IndexedDB en paralelo.
   * conServidor = false: solo IndexedDB (eventos locales), conserva la
   * última fuente conocida del servidor.
   */
  function refrescar(conServidor) {
    var consulta = Promise.resolve(servidor);

    if (conServidor === true && !consultaEnCurso) {
      consultaEnCurso = true;
      servidor = { fuente: "pendiente", registros: 0, edadMs: null, mensaje: "" };
      pintarFuente();
      consulta = consultarServidor().then(function (estado) {
        consultaEnCurso = false;
        servidor = estado;
        return estado;
      });
    }

    return Promise.all([consulta, leerLocal()])
      .then(function (resultado) {
        pintarFuente();
        return pintar(resultado[1]);
      })
      .catch(function (error) {
        consultaEnCurso = false;
        console.error("[I4] No fue posible pintar el tablero:", error);
        return null;
      });
  }

  function tableroVisible() {
    return (
      !!global.AppUI &&
      typeof global.AppUI.obtenerVistaActual === "function" &&
      global.AppUI.obtenerVistaActual() === "vista-tablero"
    );
  }

  function refrescarSiVisible() {
    if (tableroVisible()) refrescar(false);
  }

  // -------------------------------------------------------------- Wiring

  function iniciar() {
    var boton = porId("btn-tablero-actualizar");
    if (boton) {
      boton.addEventListener("click", function () {
        refrescar(true);
      });
    }

    var periodo = porId("tablero-periodo");
    if (periodo) {
      periodo.addEventListener("change", function () {
        refrescar(false);
      });
    }

    global.addEventListener("vista:cambiada", function (evento) {
      var detalle = evento && evento.detail;
      if (detalle && detalle.vista === "vista-tablero") refrescar(true);
    });

    // Cambios locales: solo se repinta si el tablero está a la vista.
    global.addEventListener("rondin:punto-cerrado", refrescarSiVisible);
    global.addEventListener("ticket:creado", refrescarSiVisible);
    global.addEventListener("outbox:actualizado", refrescarSiVisible);
    global.addEventListener("catalogos:listos", refrescarSiVisible);
  }

  global.TableroUI = {
    refrescar: refrescar,
    calcularTablero: calcularTablero,
    consultarServidor: consultarServidor,
    obtenerFuente: function () {
      return servidor;
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})(window);
