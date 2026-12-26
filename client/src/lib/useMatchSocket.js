import { useEffect, useRef, useState } from "react";
import { getWsUrl } from "./api.js";

const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 10000];
export const LIVE_STALE_TIMEOUT_MS = 8000;

export function useMatchSocket({
  matchId,
  enabled,
  lastSeqRef,
  onBall,
  onLeaderboard,
  onChat,
  onCommentary,
  onSummary,
  onReconnect,
  staleTimeoutMs = LIVE_STALE_TIMEOUT_MS,
}) {
  const [status, setStatus] = useState(() =>
    typeof navigator !== "undefined" && navigator.onLine === false
      ? "offline"
      : "connecting"
  );
  const onBallRef = useRef(onBall);
  const onLeaderboardRef = useRef(onLeaderboard);
  const onChatRef = useRef(onChat);
  const onCommentaryRef = useRef(onCommentary);
  const onSummaryRef = useRef(onSummary);
  const onReconnectRef = useRef(onReconnect);
  onBallRef.current = onBall;
  onLeaderboardRef.current = onLeaderboard;
  onChatRef.current = onChat;
  onCommentaryRef.current = onCommentary;
  onSummaryRef.current = onSummary;
  onReconnectRef.current = onReconnect;

  useEffect(() => {
    const handleOnlineGlobal = () => {
      if (!enabled) {
        onReconnectRef.current?.();
      }
    };
    const handleOfflineGlobal = () => {
      setStatus("offline");
    };
    window.addEventListener("online", handleOnlineGlobal);
    window.addEventListener("offline", handleOfflineGlobal);
    return () => {
      window.removeEventListener("online", handleOnlineGlobal);
      window.removeEventListener("offline", handleOfflineGlobal);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !matchId) {
      return undefined;
    }

    let cancelled = false;
    let ws = null;
    let retryTimer = null;
    let watchdogTimer = null;
    let attempt = 0;
    let openedAtMs = 0;
    let lastBallAtMs = 0;

    function clearWatchdog() {
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
    }

    function clearRetryTimer() {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    }

    function isOffline() {
      return typeof navigator !== "undefined" && navigator.onLine === false;
    }

    function scheduleReconnect() {
      if (cancelled || retryTimer) {
        return;
      }
      if (isOffline()) {
        setStatus("offline");
        return;
      }
      setStatus("reconnecting");
      const delay =
        RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
      attempt += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect(true);
      }, delay);
    }

    function startWatchdog() {
      clearWatchdog();
      watchdogTimer = setInterval(() => {
        if (cancelled || !ws || ws.readyState !== WebSocket.OPEN) {
          return;
        }
        if (isOffline()) {
          setStatus("offline");
          try {
            ws.close(4001, "Browser offline");
          } catch {
            // ignore
          }
          return;
        }
        const now = Date.now();
        const refTime = lastBallAtMs > 0 ? lastBallAtMs : openedAtMs;
        if (refTime > 0 && now - refTime > staleTimeoutMs) {
          setStatus("reconnecting");
          try {
            ws.close(4000, "No live balls received");
          } catch {
            scheduleReconnect();
          }
        }
      }, 1000);
    }

    function connect(isReconnect) {
      if (cancelled) {
        return;
      }
      if (isOffline()) {
        setStatus("offline");
        return;
      }
      setStatus(isReconnect ? "reconnecting" : "connecting");

      const since = lastSeqRef.current ?? 0;
      const socket = new WebSocket(getWsUrl(matchId, since));
      ws = socket;

      socket.onopen = () => {
        if (cancelled || ws !== socket) {
          socket.close(1000, "Superseded");
          return;
        }
        attempt = 0;
        openedAtMs = Date.now();
        lastBallAtMs = 0;
        setStatus("connected");
        startWatchdog();
        if (isReconnect) {
          onReconnectRef.current?.();
        }
      };

      socket.onmessage = (event) => {
        if (cancelled || ws !== socket) {
          return;
        }
        try {
          const msg = JSON.parse(event.data);
          if (msg?.type === "ball") {
            lastBallAtMs = Date.now();
            if (typeof msg.seq === "number" && msg.seq > (lastSeqRef.current ?? 0)) {
              lastSeqRef.current = msg.seq;
            }
            setStatus("live");
            onBallRef.current?.(msg);
          } else if (msg?.type === "leaderboard") {
            onLeaderboardRef.current?.(msg.leaderboard || []);
          } else if (msg?.type === "chat") {
            onChatRef.current?.(msg);
          } else if (msg?.type === "commentary") {
            onCommentaryRef.current?.(msg);
          } else if (msg?.type === "summary") {
            onSummaryRef.current?.(msg);
          }
        } catch {
          // ignore malformed messages
        }
      };

      socket.onerror = () => {
        if (cancelled || ws !== socket) {
          return;
        }
        clearWatchdog();
        setStatus(isOffline() ? "offline" : "reconnecting");
      };

      socket.onclose = () => {
        if (cancelled || ws !== socket) {
          return;
        }
        clearWatchdog();
        scheduleReconnect();
      };
    }

    function handleOnline() {
      if (cancelled) return;
      clearRetryTimer();
      attempt = 0;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        connect(true);
      } else {
        onReconnectRef.current?.();
      }
    }

    function handleOffline() {
      if (cancelled) return;
      clearRetryTimer();
      clearWatchdog();
      setStatus("offline");
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        try {
          ws.close(4001, "Browser offline");
        } catch {
          // ignore
        }
      }
    }

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    connect(false);

    return () => {
      cancelled = true;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearWatchdog();
      clearRetryTimer();
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close(1000, "Component unmounted");
      }
    };
  }, [matchId, enabled, lastSeqRef, staleTimeoutMs]);

  return status;
}
