// Registro del Service Worker
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .then((registro) =>
        console.log("[SW] Registrado con alcance:", registro.scope),
      )
      .catch((error) => console.error("[SW] Error al registrar:", error));
  });
}
