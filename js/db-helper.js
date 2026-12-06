/*
 * db-helper.js
 * Módulo de persistencia local (IndexedDB) para CheckIn Águila.
 * Fase 1: apertura de BD y creación de esquema.
 * Fase 2: operaciones de outbox para rondines y tickets.
 */

const DB_NOMBRE = "checkin-aguila-db";
const DB_VERSION = 1;

const STORE_RUTAS_CONTROL = "rutas_control";
const STORE_CHECKLISTS_ZONA = "checklists_zona";
const STORE_OUTBOX_RONDINES = "outbox_rondines";
const STORE_ORDENES_MANTENIMIENTO = "ordenes_mantenimiento";

const ESTADO_PENDIENTE = "pendiente";
const ESTADO_SINCRONIZADO = "sincronizado";
const ESTADO_ESCALADO = "escalado";
const ESTADOS_PERMITIDOS = [
  ESTADO_PENDIENTE,
  ESTADO_SINCRONIZADO,
  ESTADO_ESCALADO,
];

function crearEsquema(db, tx) {
  let storeRutas;
  let storeChecklists;
  let storeRondines;
  let storeTickets;

  if (!db.objectStoreNames.contains(STORE_RUTAS_CONTROL)) {
    storeRutas = db.createObjectStore(STORE_RUTAS_CONTROL, {
      keyPath: "idRuta",
    });
  } else {
    storeRutas = tx.objectStore(STORE_RUTAS_CONTROL);
  }

  if (!db.objectStoreNames.contains(STORE_CHECKLISTS_ZONA)) {
    storeChecklists = db.createObjectStore(STORE_CHECKLISTS_ZONA, {
      keyPath: "idPunto",
    });
  } else {
    storeChecklists = tx.objectStore(STORE_CHECKLISTS_ZONA);
  }

  if (!db.objectStoreNames.contains(STORE_OUTBOX_RONDINES)) {
    storeRondines = db.createObjectStore(STORE_OUTBOX_RONDINES, {
      keyPath: "folioRondin",
    });
  } else {
    storeRondines = tx.objectStore(STORE_OUTBOX_RONDINES);
  }

  if (!db.objectStoreNames.contains(STORE_ORDENES_MANTENIMIENTO)) {
    storeTickets = db.createObjectStore(STORE_ORDENES_MANTENIMIENTO, {
      keyPath: "folioTicket",
    });
  } else {
    storeTickets = tx.objectStore(STORE_ORDENES_MANTENIMIENTO);
  }

  // Índices para consultar y sincronizar registros pendientes (solo outbox/tickets)
  if (storeRondines && !storeRondines.indexNames.contains("estado")) {
    storeRondines.createIndex("estado", "estado", { unique: false });
  }

  if (storeRondines && !storeRondines.indexNames.contains("fechaCreacion")) {
    storeRondines.createIndex("fechaCreacion", "fechaCreacion", {
      unique: false,
    });
  }

  if (storeTickets && !storeTickets.indexNames.contains("estado")) {
    storeTickets.createIndex("estado", "estado", { unique: false });
  }

  if (storeTickets && !storeTickets.indexNames.contains("fechaCreacion")) {
    storeTickets.createIndex("fechaCreacion", "fechaCreacion", {
      unique: false,
    });
  }

  // Referencias retenidas para claridad del esquema (catálogos sin índices por ahora).
  return {
    rutasControl: storeRutas,
    checklistsZona: storeChecklists,
    outboxRondines: storeRondines,
    ordenesMantenimiento: storeTickets,
  };
}

function abrirDB() {
  return new Promise(function (resolve, reject) {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB no está disponible en este navegador."));
      return;
    }

    let errorActualizacion = null;
    const request = indexedDB.open(DB_NOMBRE, DB_VERSION);

    request.onupgradeneeded = function () {
      const db = request.result;
      const tx = request.transaction;

      try {
        crearEsquema(db, tx);
        console.log(
          "[DB] Esquema verificado/creado:",
          DB_NOMBRE,
          "v" + DB_VERSION,
        );
      } catch (error) {
        errorActualizacion = error;
        console.error("[DB] Error durante la actualización del esquema:", error);
        if (tx) {
          tx.abort();
        }
        // Se rechaza en onerror/onabort del request para evitar doble rechazo.
      }
    };

    request.onsuccess = function () {
      const db = request.result;

      // Si otra pestaña pide una versión nueva, cerramos para no bloquearla.
      db.onversionchange = function () {
        console.warn(
          "[DB] Se detectó un cambio de versión en otra pestaña. Cerrando conexión.",
        );
        db.close();
      };

      resolve(db);
    };

    request.onerror = function () {
      const error =
        errorActualizacion ||
        request.error ||
        new Error("Error desconocido al abrir la base de datos.");
      console.error("[DB] Error al abrir la base de datos:", error);
      reject(error);
    };

    request.onblocked = function () {
      // La apertura/actualización queda en espera mientras otra pestaña mantenga
      // abierta una conexión con versión anterior.
      console.warn(
        "[DB] Apertura/actualización bloqueada. Cierra otras pestañas de CheckIn Águila e inténtalo de nuevo.",
      );
    };
  })
    .then(function (db) {
      console.log("[DB] Conexión abierta:", db.name, "v" + db.version);
      return db;
    })
    .catch(function (error) {
      console.error("[DB] No se pudo abrir la base de datos:", error);
      throw error;
    });
}

function cerrarDB(db) {
  if (db && typeof db.close === "function") {
    db.close();
  }
}

function esObjetoPlano(valor) {
  if (valor === null || typeof valor !== "object" || Array.isArray(valor)) {
    return false;
  }

  const proto = Object.getPrototypeOf(valor);
  return proto === Object.prototype || proto === null;
}

function esFolioValido(folio) {
  return typeof folio === "string" && folio.trim() !== "";
}

function esEstadoValido(estado) {
  return ESTADOS_PERMITIDOS.indexOf(estado) !== -1;
}

function crearErrorOperacion(mensaje) {
  return new Error(mensaje);
}

function prepararRegistroNuevo(registro, keyPath, nombreEntidad) {
  if (!esObjetoPlano(registro)) {
    throw crearErrorOperacion(
      "El registro de " + nombreEntidad + " debe ser un objeto plano válido.",
    );
  }

  const folio = registro[keyPath];
  if (!esFolioValido(folio)) {
    throw crearErrorOperacion(
      'El folio "' +
        keyPath +
        '" de ' +
        nombreEntidad +
        " es obligatorio y debe ser una cadena no vacía.",
    );
  }

  const tieneEstado = Object.prototype.hasOwnProperty.call(registro, "estado");
  if (tieneEstado) {
    const estadoInicial = registro.estado;
    const estadoAusenteONulo =
      estadoInicial === undefined || estadoInicial === null;

    if (!estadoAusenteONulo && estadoInicial !== ESTADO_PENDIENTE) {
      if (!esEstadoValido(estadoInicial)) {
        throw crearErrorOperacion(
          "Estado inicial inválido para " +
            nombreEntidad +
            ': "' +
            estadoInicial +
            '". Solo se permite "pendiente" al crear el registro (o dejar el estado ausente/null para asignarlo automáticamente).',
        );
      }
      throw crearErrorOperacion(
        "No se puede crear un registro de " +
          nombreEntidad +
          ' con estado "' +
          estadoInicial +
          '". El estado inicial debe ser "pendiente".',
      );
    }
  }

  const copia = {};
  Object.keys(registro).forEach(function (clave) {
    copia[clave] = registro[clave];
  });

  if (copia.estado === undefined || copia.estado === null) {
    copia.estado = ESTADO_PENDIENTE;
  }

  if (copia.fechaCreacion === undefined || copia.fechaCreacion === null) {
    copia.fechaCreacion = Date.now();
  }

  return copia;
}

function validarFolioConsulta(folio, keyPath, nombreEntidad) {
  if (!esFolioValido(folio)) {
    throw crearErrorOperacion(
      'El folio "' +
        keyPath +
        '" de ' +
        nombreEntidad +
        " es obligatorio para la consulta y debe ser una cadena no vacía.",
    );
  }
}

function validarEstadoConsulta(estado, nombreEntidad) {
  if (!esEstadoValido(estado)) {
    throw crearErrorOperacion(
      "Estado inválido para " +
        nombreEntidad +
        ': "' +
        estado +
        '". Estados permitidos: ' +
        ESTADOS_PERMITIDOS.join(", ") +
        ".",
    );
  }
}

function obtenerMensajeErrorDuplicado(nombreStore, keyPath, folio) {
  return (
    "Folio duplicado en " +
    nombreStore +
    ": ya existe un registro con " +
    keyPath +
    ' "' +
    folio +
    '".'
  );
}

function esErrorConstraint(error) {
  return !!error && error.name === "ConstraintError";
}

function agregarRegistro(storeName, keyPath, registro, nombreEntidad) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      let registroPreparado;
      let tx;
      let store;
      let request;
      let terminado = false;

      function rechazarUnaVez(error) {
        if (terminado) {
          return;
        }
        terminado = true;
        reject(error);
      }

      try {
        registroPreparado = prepararRegistroNuevo(registro, keyPath, nombreEntidad);
      } catch (error) {
        cerrarDB(db);
        reject(error);
        return;
      }

      try {
        tx = db.transaction(storeName, "readwrite");

        tx.oncomplete = function () {
          if (terminado) {
            return;
          }
          terminado = true;
          resolve(registroPreparado);
        };

        tx.onerror = function () {
          const errorBase = tx.error || request.error;
          if (esErrorConstraint(errorBase)) {
            rechazarUnaVez(
              crearErrorOperacion(
                obtenerMensajeErrorDuplicado(storeName, keyPath, registroPreparado[keyPath]),
              ),
            );
            return;
          }
          rechazarUnaVez(
            errorBase ||
              crearErrorOperacion(
                "Error de transacción al agregar el registro en " + storeName + ".",
              ),
          );
        };

        tx.onabort = function () {
          const errorBase = tx.error || request.error;
          if (esErrorConstraint(errorBase)) {
            rechazarUnaVez(
              crearErrorOperacion(
                obtenerMensajeErrorDuplicado(storeName, keyPath, registroPreparado[keyPath]),
              ),
            );
            return;
          }
          rechazarUnaVez(
            errorBase ||
              crearErrorOperacion(
                "La transacción para agregar en " + storeName + " fue abortada.",
              ),
          );
        };

        store = tx.objectStore(storeName);
        request = store.add(registroPreparado);

        request.onerror = function () {
          if (esErrorConstraint(request.error)) {
            rechazarUnaVez(
              crearErrorOperacion(
                obtenerMensajeErrorDuplicado(storeName, keyPath, registroPreparado[keyPath]),
              ),
            );
            return;
          }
          // tx.onerror/tx.onabort manejarán el rechazo final si aplica.
        };
      } catch (error) {
        rechazarUnaVez(error);
      }
    }).finally(function () {
      cerrarDB(db);
    });
  });
}

function obtenerRegistroPorFolio(storeName, keyPath, folio, nombreEntidad) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      let tx;
      let store;
      let request;
      let resultado = null;

      try {
        validarFolioConsulta(folio, keyPath, nombreEntidad);
      } catch (error) {
        cerrarDB(db);
        reject(error);
        return;
      }

      try {
        tx = db.transaction(storeName, "readonly");
        store = tx.objectStore(storeName);
        request = store.get(folio);

        request.onsuccess = function () {
          resultado = request.result || null;
        };

        request.onerror = function () {
          reject(
            request.error ||
              crearErrorOperacion(
                "Error al consultar el folio " + folio + " en " + storeName + ".",
              ),
          );
        };

        tx.oncomplete = function () {
          resolve(resultado);
        };

        tx.onerror = function () {
          reject(
            tx.error ||
              crearErrorOperacion(
                "Error de transacción al consultar en " + storeName + ".",
              ),
          );
        };

        tx.onabort = function () {
          reject(
            tx.error ||
              crearErrorOperacion(
                "La transacción de consulta en " + storeName + " fue abortada.",
              ),
          );
        };
      } catch (error) {
        reject(error);
      }
    }).finally(function () {
      cerrarDB(db);
    });
  });
}

function listarRegistros(storeName, nombreEntidad) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      let tx;
      let store;
      let request;
      let resultados = [];

      try {
        tx = db.transaction(storeName, "readonly");
        store = tx.objectStore(storeName);
        request = store.getAll();

        request.onsuccess = function () {
          resultados = request.result || [];
        };

        request.onerror = function () {
          reject(
            request.error ||
              crearErrorOperacion(
                "Error al listar registros de " + nombreEntidad + " (" + storeName + ").",
              ),
          );
        };

        tx.oncomplete = function () {
          resolve(resultados);
        };

        tx.onerror = function () {
          reject(
            tx.error ||
              crearErrorOperacion(
                "Error de transacción al listar " + nombreEntidad + ".",
              ),
          );
        };

        tx.onabort = function () {
          reject(
            tx.error ||
              crearErrorOperacion(
                "La transacción de listado de " + nombreEntidad + " fue abortada.",
              ),
          );
        };
      } catch (error) {
        reject(error);
      }
    }).finally(function () {
      cerrarDB(db);
    });
  });
}

function listarRegistrosPorEstado(storeName, estado, nombreEntidad) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      let tx;
      let store;
      let indice;
      let request;
      let resultados = [];

      try {
        validarEstadoConsulta(estado, nombreEntidad);
      } catch (error) {
        cerrarDB(db);
        reject(error);
        return;
      }

      try {
        tx = db.transaction(storeName, "readonly");
        store = tx.objectStore(storeName);
        indice = store.index("estado");
        request = indice.getAll(estado);

        request.onsuccess = function () {
          resultados = request.result || [];
        };

        request.onerror = function () {
          reject(
            request.error ||
              crearErrorOperacion(
                "Error al listar " +
                  nombreEntidad +
                  ' por estado "' +
                  estado +
                  '" en ' +
                  storeName +
                  ".",
              ),
          );
        };

        tx.oncomplete = function () {
          resolve(resultados);
        };

        tx.onerror = function () {
          reject(
            tx.error ||
              crearErrorOperacion(
                "Error de transacción al listar " +
                  nombreEntidad +
                  " por estado en " +
                  storeName +
                  ".",
              ),
          );
        };

        tx.onabort = function () {
          reject(
            tx.error ||
              crearErrorOperacion(
                "La transacción de listado por estado en " +
                  storeName +
                  " fue abortada.",
              ),
          );
        };
      } catch (error) {
        reject(error);
      }
    }).finally(function () {
      cerrarDB(db);
    });
  });
}

function actualizarEstadoRegistro(storeName, keyPath, folio, nuevoEstado, nombreEntidad) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      let tx;
      let store;
      let requestGet;
      let registroActualizado = null;
      let terminado = false;

      function rechazarUnaVez(error) {
        if (terminado) {
          return;
        }
        terminado = true;
        reject(error);
      }

      function abortarConError(error) {
        rechazarUnaVez(error);
        if (tx) {
          try {
            tx.abort();
          } catch (abortError) {
            // La transacción puede estar inactiva o ya finalizada; el rechazo original se conserva.
          }
        }
      }

      try {
        validarFolioConsulta(folio, keyPath, nombreEntidad);
        validarEstadoConsulta(nuevoEstado, nombreEntidad);

        if (nuevoEstado !== ESTADO_SINCRONIZADO && nuevoEstado !== ESTADO_ESCALADO) {
          throw crearErrorOperacion(
            "Transición de estado no permitida para " +
              nombreEntidad +
              ': solo se permite cambiar desde "pendiente" a "sincronizado" o "escalado".',
          );
        }
      } catch (error) {
        cerrarDB(db);
        reject(error);
        return;
      }

      try {
        tx = db.transaction(storeName, "readwrite");

        tx.oncomplete = function () {
          if (terminado) {
            return;
          }
          terminado = true;
          resolve(registroActualizado);
        };

        tx.onerror = function () {
          rechazarUnaVez(
            tx.error ||
              crearErrorOperacion(
                "Error de transacción al actualizar estado en " + storeName + ".",
              ),
          );
        };

        tx.onabort = function () {
          rechazarUnaVez(
            tx.error ||
              crearErrorOperacion(
                "La transacción de actualización de estado en " +
                  storeName +
                  " fue abortada.",
              ),
          );
        };

        store = tx.objectStore(storeName);
        requestGet = store.get(folio);

        requestGet.onerror = function () {
          rechazarUnaVez(
            requestGet.error ||
              crearErrorOperacion(
                "Error al consultar el registro " + folio + " en " + storeName + ".",
              ),
          );
        };

        requestGet.onsuccess = function () {
          const registro = requestGet.result;

          if (!registro) {
            abortarConError(
              crearErrorOperacion(
                "No existe un registro de " +
                  nombreEntidad +
                  " con folio \"" +
                  folio +
                  '" en ' +
                  storeName +
                  ".",
              ),
            );
            return;
          }

          const estadoActual = registro.estado;

          if (!esEstadoValido(estadoActual)) {
            abortarConError(
              crearErrorOperacion(
                "El registro " +
                  folio +
                  " de " +
                  nombreEntidad +
                  ' tiene un estado actual inválido ("' +
                  estadoActual +
                  '"). No se puede actualizar.',
              ),
            );
            return;
          }

          if (estadoActual === ESTADO_SINCRONIZADO) {
            abortarConError(
              crearErrorOperacion(
                "No se puede modificar el registro " +
                  folio +
                  " de " +
                  nombreEntidad +
                  " porque ya está sincronizado.",
              ),
            );
            return;
          }

          if (estadoActual === ESTADO_ESCALADO) {
            abortarConError(
              crearErrorOperacion(
                "No se puede modificar ni reactivar el registro " +
                  folio +
                  " de " +
                  nombreEntidad +
                  " porque ya está escalado.",
              ),
            );
            return;
          }

          if (estadoActual !== ESTADO_PENDIENTE) {
            abortarConError(
              crearErrorOperacion(
                "Transición de estado no permitida para " +
                  nombreEntidad +
                  ': solo se permite cambiar desde "pendiente". Estado actual: "' +
                  estadoActual +
                  '".',
              ),
            );
            return;
          }

          if (nuevoEstado === estadoActual) {
            abortarConError(
              crearErrorOperacion(
                "El registro " +
                  folio +
                  " de " +
                  nombreEntidad +
                  ' ya se encuentra en estado "' +
                  estadoActual +
                  '".',
              ),
            );
            return;
          }

          registro.estado = nuevoEstado;
          registroActualizado = registro;

          let requestPut;
          try {
            requestPut = store.put(registro);
          } catch (error) {
            abortarConError(
              error ||
                crearErrorOperacion(
                  "Error síncrono al intentar actualizar el estado del registro " +
                    folio +
                    " en " +
                    storeName +
                    ".",
                ),
            );
            return;
          }

          requestPut.onerror = function () {
            rechazarUnaVez(
              requestPut.error ||
                crearErrorOperacion(
                  "Error al actualizar el estado del registro " +
                    folio +
                    " en " +
                    storeName +
                    ".",
                ),
            );
          };
        };
      } catch (error) {
        abortarConError(error);
      }
    }).finally(function () {
      cerrarDB(db);
    });
  });
}

// API pública - outbox_rondines
function agregarRondin(registro) {
  return agregarRegistro(
    STORE_OUTBOX_RONDINES,
    "folioRondin",
    registro,
    "rondín",
  );
}

function obtenerRondinPorFolio(folio) {
  return obtenerRegistroPorFolio(
    STORE_OUTBOX_RONDINES,
    "folioRondin",
    folio,
    "rondín",
  );
}

function listarRondines() {
  return listarRegistros(STORE_OUTBOX_RONDINES, "rondines");
}

function listarRondinesPorEstado(estado) {
  return listarRegistrosPorEstado(STORE_OUTBOX_RONDINES, estado, "rondines");
}

function actualizarEstadoRondin(folio, nuevoEstado) {
  return actualizarEstadoRegistro(
    STORE_OUTBOX_RONDINES,
    "folioRondin",
    folio,
    nuevoEstado,
    "rondín",
  );
}

// API pública - ordenes_mantenimiento
function agregarTicket(registro) {
  return agregarRegistro(
    STORE_ORDENES_MANTENIMIENTO,
    "folioTicket",
    registro,
    "ticket",
  );
}

function obtenerTicketPorFolio(folio) {
  return obtenerRegistroPorFolio(
    STORE_ORDENES_MANTENIMIENTO,
    "folioTicket",
    folio,
    "ticket",
  );
}

function listarTickets() {
  return listarRegistros(STORE_ORDENES_MANTENIMIENTO, "tickets");
}

function listarTicketsPorEstado(estado) {
  return listarRegistrosPorEstado(STORE_ORDENES_MANTENIMIENTO, estado, "tickets");
}

function actualizarEstadoTicket(folio, nuevoEstado) {
  return actualizarEstadoRegistro(
    STORE_ORDENES_MANTENIMIENTO,
    "folioTicket",
    folio,
    nuevoEstado,
    "ticket",
  );
}
