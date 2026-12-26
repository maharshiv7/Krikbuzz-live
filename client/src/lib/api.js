export const API_BASE_URL = (
  import.meta.env.VITE_API_URL || "http://localhost:4000"
)
  .trim()
  .replace(/\/+$/, "");

export function getWsUrl(matchId, since = 0) {
  const parsed = new URL(API_BASE_URL);
  const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  return `${wsProtocol}//${parsed.host}/ws?matchId=${encodeURIComponent(
    matchId
  )}&since=${encodeURIComponent(since)}`;
}

export class ApiError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

async function apiRequest(
  path,
  { method = "GET", body = undefined, token = null, onUnauthorized = null } = {}
) {
  const headers = {};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Network error: unable to reach the server");
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 401 && token && typeof onUnauthorized === "function") {
      onUnauthorized();
    }
    const detailMsg = data?.details?.[0]?.message;
    throw new ApiError(
      response.status,
      detailMsg || data?.error || `Request failed (${response.status})`,
      data?.details ?? null
    );
  }

  return data;
}

export function fetchMatches() {
  return apiRequest("/api/matches");
}

export function fetchBalls(matchId, since = 0) {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`);
}

export function fetchLeaderboard(matchId) {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
}

export function fetchChatMessages(matchId) {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat`);
}

export function fetchSummaries(matchId) {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/summaries`);
}

export function postChatMessage(matchId, { text }, token, onUnauthorized) {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
    method: "POST",
    body: { text },
    token,
    onUnauthorized,
  });
}

export function askMatch(matchId, { question }, token = null, onUnauthorized = null) {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: "POST",
    body: { question },
    token,
    onUnauthorized,
  });
}

export function signupUser({ name, email, password }) {
  return apiRequest("/api/auth/signup", {
    method: "POST",
    body: { name, email, password },
  });
}

export function loginUser({ email, password }) {
  return apiRequest("/api/auth/login", {
    method: "POST",
    body: { email, password },
  });
}

export function placePrediction(matchId, { innings, over, bucket }, token, onUnauthorized) {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
    method: "POST",
    body: { innings, over, bucket },
    token,
    onUnauthorized,
  });
}

export function simulateBall(matchId, token, onUnauthorized) {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/simulate`, {
    method: "POST",
    token,
    onUnauthorized,
  });
}

export function fetchVapidPublicKey() {
  return apiRequest("/api/push/vapid-public-key");
}

export function subscribeWicketAlerts({ subscription, matchId = "demo" }, token = null, onUnauthorized = null) {
  return apiRequest("/api/push/subscribe", {
    method: "POST",
    body: { subscription, matchId },
    token,
    onUnauthorized,
  });
}

export function unsubscribeWicketAlerts({ endpoint }, token = null) {
  return apiRequest("/api/push/subscribe", {
    method: "DELETE",
    body: { endpoint },
    token,
  });
}
