const SESSION_KEY = "krikbuzz_session_v1";
const PREDICTIONS_KEY_PREFIX = "krikbuzz_preds_v1_";

export function decodeJwtPayload(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) {
      return null;
    }
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

export function isTokenExpired(token) {
  if (!token || typeof token !== "string") {
    return true;
  }
  const payload = decodeJwtPayload(token);
  if (!payload || typeof payload.exp !== "number") {
    return true;
  }
  return Date.now() >= payload.exp * 1000 - 5000;
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) {
      return { token: null, user: null, expired: false };
    }
    const parsed = JSON.parse(raw);
    if (!parsed?.token || !parsed?.user) {
      return { token: null, user: null, expired: false };
    }
    if (isTokenExpired(parsed.token)) {
      localStorage.removeItem(SESSION_KEY);
      return { token: null, user: null, expired: true };
    }
    return { token: parsed.token, user: parsed.user, expired: false };
  } catch {
    return { token: null, user: null, expired: false };
  }
}

export function saveSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

export function loadUserPredictions(userId) {
  if (!userId) {
    return {};
  }
  try {
    const raw = localStorage.getItem(`${PREDICTIONS_KEY_PREFIX}${userId}`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveUserPredictions(userId, predictionsMap) {
  if (!userId) {
    return;
  }
  try {
    localStorage.setItem(
      `${PREDICTIONS_KEY_PREFIX}${userId}`,
      JSON.stringify(predictionsMap)
    );
  } catch {
    // ignore storage quota errors
  }
}
