/*
 * db-helper.js
 * Módulo de persistencia local (IndexedDB) para CheckIn Águila.
 * Fase 1: apertura de BD y creación de esquema (sin CRUD).
 */

const DB_NOMBRE = "checkin-aguila-db";
const DB_VERSION = 1;

const STORE_RUTAS_CONTROL = "rutas_control";
const STORE_CHECKLISTS_ZONA = "checklists_zona";
const STORE_OUTBOX_RONDINES = "outbox_rondines";
const STORE_ORDENES_MANTENIMIENTO = "ordenes_mantenimiento";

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
