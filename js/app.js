let eventoInstalacionDiferido = null;

// Captura del evento de instalación (Android / Chrome)
window.addEventListener("beforeinstallprompt", (event) => {
  // Evita que el mini-banner automático aparezca antes de tiempo
  event.preventDefault();
  eventoInstalacionDiferido = event;

  // Muestra el botón personalizado de instalación en la UI
  const btnInstalar = document.getElementById("btn-instalar");
  btnInstalar.hidden = false;
});

// Botón de instalación
document.getElementById("btn-instalar").addEventListener("click", () => {
  if (!eventoInstalacionDiferido) return;

  eventoInstalacionDiferido.prompt();

  eventoInstalacionDiferido.userChoice.then((resultado) => {
    if (resultado.outcome === "accepted") {
      document.getElementById("btn-instalar").hidden = true;
    }
    eventoInstalacionDiferido = null;
  });
});

// Guía de instalación manual (Feature Detection)
const soportaPromptInstalacion = "onbeforeinstallprompt" in window;

function estaInstaladaComoApp() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    navigator.standalone === true
  );
}

if (!soportaPromptInstalacion && !estaInstaladaComoApp()) {
  document.getElementById("guia-ios").hidden = false;
}

document.getElementById("btn-cerrar-guia-ios").addEventListener("click", () => {
  document.getElementById("guia-ios").hidden = true;
});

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
