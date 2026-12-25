import { useEffect, useRef, useState } from "react";
import { getWsUrl } from "./api.js";

const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 10000];

export function useMatchSocket({
  matchId,
  enabled,
  lastSeqRef,
  onBall,
  onLeaderboard,
}) {
  const [status, setStatus] = useState("connecting");
  const onBallRef = useRef(onBall);
  const onLeaderboardRef = useRef(onLeaderboard);
  onBallRef.current = onBall;
  onLeaderboardRef.current = onLeaderboard;

  useEffect(() => {
    if (!enabled || !matchId) {
      return undefined;
    }

    let cancelled = false;
    let ws = null;
    let retryTimer = null;
    let attempt = 0;

    function connect(isReconnect) {
      if (cancelled) {
        return;
      }
      setStatus(isReconnect ? "reconnecting" : "connecting");

      const since = lastSeqRef.current ?? 0;
      ws = new WebSocket(getWsUrl(matchId, since));

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        attempt = 0;
        setStatus("live");
      };

      ws.onmessage = (event) => {
        if (cancelled) {
          return;
        }
        try {
          const msg = JSON.parse(event.data);
          if (msg?.type === "ball") {
            onBallRef.current?.(msg);
          } else if (msg?.type === "leaderboard") {
            onLeaderboardRef.current?.(msg.leaderboard || []);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        if (!cancelled) {
          setStatus("reconnecting");
        }
      };

      ws.onclose = () => {
        if (cancelled) {
          return;
        }
        setStatus("reconnecting");
        const delay =
          RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
        attempt += 1;
        retryTimer = setTimeout(() => connect(true), delay);
      };
    }

    connect(false);

    return () => {
      cancelled = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
      if (ws && ws.readyState !== WebSocket.CLOSED) {
        ws.close(1000, "Component unmounted");
      }
    };
  }, [matchId, enabled, lastSeqRef]);

  return status;
}
