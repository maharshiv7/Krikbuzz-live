export function registerServiceWorker({ reloadOnUpdate = true } = {}) {
  if (
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator) ||
    !import.meta.env.PROD
  ) {
    return null;
  }

  let refreshing = false;
  const hadController = Boolean(navigator.serviceWorker.controller);

  if (reloadOnUpdate) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || refreshing || navigator.onLine === false) {
        return;
      }
      refreshing = true;
      window.location.reload();
    });
  }

  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register("/sw.js", {
        updateViaCache: "none",
      });

      const checkForUpdate = () => {
        if (navigator.onLine !== false) {
          registration.update().catch(() => {});
        }
      };

      window.addEventListener("online", checkForUpdate);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          checkForUpdate();
        }
      });
    } catch {
      // ignore SW registration failures in restricted environments
    }
  });

  return true;
}
