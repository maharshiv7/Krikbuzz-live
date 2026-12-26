import {
  fetchVapidPublicKey,
  subscribeWicketAlerts,
  unsubscribeWicketAlerts,
} from "./api.js";

export function isIosDevice() {
  if (typeof navigator === "undefined") {
    return false;
  }
  const ua = navigator.userAgent || "";
  const isClassicIos = /iPad|iPhone|iPod/i.test(ua);
  const isIpadOs = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return isClassicIos || isIpadOs;
}

export function isStandalonePwa() {
  if (typeof window === "undefined") {
    return false;
  }
  return Boolean(
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
      window.navigator?.standalone === true
  );
}

export function getPushSupportState() {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return "unsupported";
  }
  if (isIosDevice() && !isStandalonePwa()) {
    return "needs_ios_install";
  }
  if (
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    return "unsupported";
  }
  return "supported";
}

export function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function getSwRegistration() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) {
    return existing;
  }
  if (import.meta.env.DEV) {
    try {
      return await navigator.serviceWorker.register("/sw.js", {
        updateViaCache: "none",
      });
    } catch {
      return null;
    }
  }
  try {
    return await navigator.serviceWorker.ready;
  } catch {
    return null;
  }
}

export async function getExistingPushSubscription() {
  if (getPushSupportState() !== "supported" || Notification.permission !== "granted") {
    return null;
  }
  try {
    const reg = await getSwRegistration();
    if (!reg?.pushManager) {
      return null;
    }
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function enableWicketPush({ matchId = "demo", token = null, onUnauthorized = null } = {}) {
  const support = getPushSupportState();
  if (support === "needs_ios_install") {
    throw new Error(
      "On iPhone/iPad, tap Share → Add to Home Screen first, then open the installed app to enable Wicket alerts."
    );
  }
  if (support !== "supported") {
    throw new Error("Push notifications are not supported on this browser.");
  }
  if (Notification.permission === "denied") {
    throw new Error(
      "Notifications are blocked in your browser settings. Allow notifications for this site and try again."
    );
  }

  const keyInfo = await fetchVapidPublicKey().catch(() => null);
  if (!keyInfo?.enabled || !keyInfo?.publicKey) {
    throw new Error("Wicket push alerts are not configured on the server yet.");
  }

  const permission =
    Notification.permission === "granted"
      ? "granted"
      : await Notification.requestPermission();

  if (permission === "denied") {
    throw new Error(
      "Notifications were blocked. Allow notifications in browser settings to enable Wicket alerts."
    );
  }
  if (permission !== "granted") {
    throw new Error("Notification permission was dismissed.");
  }

  const reg = await getSwRegistration();
  if (!reg?.pushManager) {
    throw new Error("Service worker is not ready yet. Reload once and try again.");
  }

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyInfo.publicKey),
    });
  }

  const json = typeof sub.toJSON === "function" ? sub.toJSON() : {};
  await subscribeWicketAlerts(
    {
      subscription: {
        endpoint: sub.endpoint,
        keys: {
          p256dh: json.keys?.p256dh || "",
          auth: json.keys?.auth || "",
        },
      },
      matchId,
    },
    token,
    onUnauthorized
  );

  return sub;
}

export async function disableWicketPush({ token = null } = {}) {
  try {
    const reg = await getSwRegistration();
    const sub = await reg?.pushManager?.getSubscription?.();
    if (!sub) {
      return { removed: false };
    }
    const endpoint = sub.endpoint;
    await unsubscribeWicketAlerts({ endpoint }, token).catch(() => {});
    await sub.unsubscribe().catch(() => {});
    return { removed: true };
  } catch {
    return { removed: false };
  }
}
