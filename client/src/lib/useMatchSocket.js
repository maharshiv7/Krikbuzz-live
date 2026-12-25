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
  staleTimeoutMs = LIVE_STALE_TIMEOUT_MS,
}) {
  const [status, setStatus] = useState("connecting");
  const onBallRef = useRef(onBall);
  const onLeaderboardRef = useRef(onLeaderboard);
  const onChatRef = useRef(onChat);
  const onCommentaryRef = useRef(onCommentary);
  onBallRef.current = onBall;
  onLeaderboardRef.current = onLeaderboard;
  onChatRef.current = onChat;
  onCommentaryRef.current = onCommentary;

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

    function scheduleReconnect() {
      if (cancelled || retryTimer) {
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
        // Not "live" yet until a ball actually arrives.
        setStatus("connected");
        startWatchdog();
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
        setStatus("reconnecting");
      };

      socket.onclose = () => {
        if (cancelled || ws !== socket) {
          return;
        }
        clearWatchdog();
        scheduleReconnect();
      };
    }

    connect(false);

    return () => {
      cancelled = true;
      clearWatchdog();
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close(1000, "Component unmounted");
      }
    };
  }, [matchId, enabled, lastSeqRef, staleTimeoutMs]);

  return status;
}
