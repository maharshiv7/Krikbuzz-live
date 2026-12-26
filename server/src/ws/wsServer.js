import WebSocket, { WebSocketServer } from "ws";

export const WS_PATH = "/ws";
export const WS_CLOSE_BAD_REQUEST = 4400;
export const WS_CLOSE_NOT_FOUND = 4404;
export const WS_CLOSE_SLOW_CLIENT = 4408;
export const DEFAULT_PING_INTERVAL_MS = 30_000;
export const DEFAULT_MAX_BUFFERED_BYTES = 64 * 1024;
export const DEFAULT_MAX_BUFFERED_BALLS = 500;

function parseSinceParam(searchParams) {
  const values = searchParams.getAll("since");
  if (values.length === 0) {
    return 0;
  }
  if (values.length > 1) {
    return null;
  }
  const raw = values[0];
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

function parseMatchIdParam(searchParams) {
  const values = searchParams.getAll("matchId");
  if (values.length !== 1 || !values[0].trim()) {
    return null;
  }
  return values[0].trim();
}

export function attachWebSocketServer({
  server,
  simulator,
  predictionService = null,
  chatService = null,
  commentaryService = null,
  summaryService = null,
  redisBus = null,
  pingIntervalMs = DEFAULT_PING_INTERVAL_MS,
  maxBufferedBytes = DEFAULT_MAX_BUFFERED_BYTES,
  maxBufferedBalls = DEFAULT_MAX_BUFFERED_BALLS,
  logger = console,
}) {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set();
  const remoteWatchers = new Map(); // instanceId -> { matchCounts: Map<matchId, number>, updatedAt }

  function publishLocalWatchers() {
    if (!redisBus || !redisBus.isConnected()) {
      return;
    }
    const counts = {};
    for (const client of clients) {
      if (!client.closed && client.matchId) {
        counts[client.matchId] = (counts[client.matchId] || 0) + 1;
      }
    }
    void redisBus.publish("watchers", {
      instanceId: redisBus.instanceId,
      counts,
    });
  }

  function removeClient(client, { terminate = false, closeCode = null, closeReason = "" } = {}) {
    if (!client.closed) {
      client.closed = true;
      client.buffer = [];
      clients.delete(client);
      publishLocalWatchers();
    }

    try {
      if (terminate) {
        if (client.ws.readyState !== WebSocket.CLOSED) {
          client.ws.terminate();
        }
      } else if (closeCode !== null && client.ws.readyState === WebSocket.OPEN) {
        client.ws.close(closeCode, closeReason);
      }
    } catch {
      // Never let a misbehaving socket break cleanup or other clients.
    }
  }

  function sendPayload(client, payload, seq) {
    if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
      removeClient(client);
      return false;
    }

    if (client.ws.bufferedAmount > maxBufferedBytes) {
      removeClient(client, {
        terminate: true,
        closeCode: WS_CLOSE_SLOW_CLIENT,
        closeReason: "Client too slow",
      });
      return false;
    }

    try {
      client.ws.send(payload);
      client.lastSentSeq = seq;
      return true;
    } catch (error) {
      logger.error("WebSocket send failed; dropping client:", error?.message || error);
      removeClient(client, { terminate: true });
      return false;
    }
  }

  function handleBall(ball) {
    if (clients.size === 0) {
      return;
    }

    const payload = JSON.stringify(ball);
    const broadcastStartMs = Date.now();
    let sentCount = 0;

    for (const client of Array.from(clients)) {
      if (client.closed || client.matchId !== ball.matchId) {
        continue;
      }

      if (!client.ready) {
        if (client.buffer.length >= maxBufferedBalls) {
          removeClient(client, { terminate: true });
          continue;
        }
        client.buffer.push(ball);
        continue;
      }

      if (ball.seq <= client.lastSentSeq) {
        continue;
      }

      if (sendPayload(client, payload, ball.seq)) {
        sentCount += 1;
      }
    }

    const broadcastMs = Date.now() - broadcastStartMs;
    if (sentCount > 0 && typeof logger?.info === "function") {
      logger.info(
        `[ws] broadcast seq=${ball.seq} clients=${sentCount} broadcastMs=${broadcastMs}`
      );
    }
  }

  function sendNonBallPayload(client, payload) {
    if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
      removeClient(client);
      return false;
    }

    if (client.ws.bufferedAmount > maxBufferedBytes) {
      removeClient(client, {
        terminate: true,
        closeCode: WS_CLOSE_SLOW_CLIENT,
        closeReason: "Client too slow",
      });
      return false;
    }

    try {
      client.ws.send(payload);
      return true;
    } catch (error) {
      logger.error("WebSocket message send failed:", error?.message || error);
      removeClient(client, { terminate: true });
      return false;
    }
  }

  function deliverLeaderboard(event) {
    if (clients.size === 0 || !event?.matchId) {
      return;
    }

    const payload = JSON.stringify({
      type: "leaderboard",
      matchId: event.matchId,
      leaderboard: event.leaderboard,
    });

    for (const client of Array.from(clients)) {
      if (client.closed || !client.ready || client.matchId !== event.matchId) {
        continue;
      }
      sendNonBallPayload(client, payload);
    }
  }

  function handleLeaderboard(event) {
    deliverLeaderboard(event);
    if (redisBus && event?.matchId) {
      void redisBus.publish("leaderboard", event);
    }
  }

  function deliverChat(chatMessage) {
    if (clients.size === 0 || !chatMessage?.matchId) {
      return;
    }

    const payload = JSON.stringify({
      type: "chat",
      id: chatMessage.id,
      matchId: chatMessage.matchId,
      matchNumber: chatMessage.matchNumber,
      userId: chatMessage.userId,
      name: chatMessage.name,
      text: chatMessage.text,
      createdAt: chatMessage.createdAt,
    });

    for (const client of Array.from(clients)) {
      if (client.closed || client.matchId !== chatMessage.matchId) {
        continue;
      }
      if (!client.chatReady) {
        if (client.chatBuffer.length < 100) {
          client.chatBuffer.push(chatMessage);
        }
        continue;
      }
      if (client.sentChatIds.has(chatMessage.id)) {
        continue;
      }
      if (sendNonBallPayload(client, payload)) {
        client.sentChatIds.add(chatMessage.id);
      }
    }
  }

  function handleChat(chatMessage) {
    deliverChat(chatMessage);
    if (redisBus && chatMessage?.matchId) {
      void redisBus.publish("chat", chatMessage);
    }
  }

  function deliverCommentary(event) {
    if (!event?.matchId) {
      return;
    }
    if (typeof simulator.updateBallCommentary === "function" && typeof event.ballSeq === "number") {
      simulator.updateBallCommentary(event.ballSeq, {
        commentary: event.commentary,
        commentarySource: event.commentarySource,
      });
    }
    if (clients.size === 0) {
      return;
    }

    const payload = JSON.stringify({
      type: "commentary",
      matchId: event.matchId,
      ballSeq: event.ballSeq,
      commentary: event.commentary,
      commentarySource: event.commentarySource,
    });

    for (const client of Array.from(clients)) {
      if (client.closed || !client.ready || client.matchId !== event.matchId) {
        continue;
      }
      if (client.sentCommentarySeqs.has(event.ballSeq)) {
        continue;
      }
      if (sendNonBallPayload(client, payload)) {
        client.sentCommentarySeqs.add(event.ballSeq);
      }
    }
  }

  function handleCommentary(event) {
    deliverCommentary(event);
    if (redisBus && event?.matchId) {
      void redisBus.publish("commentary", event);
    }
  }

  function deliverSummary(summaryEvent) {
    if (clients.size === 0 || !summaryEvent?.matchId) {
      return;
    }

    const payload = JSON.stringify({
      type: "summary",
      id: summaryEvent.id,
      matchId: summaryEvent.matchId,
      matchNumber: summaryEvent.matchNumber,
      innings: summaryEvent.innings,
      battingTeam: summaryEvent.battingTeam,
      bowlingTeam: summaryEvent.bowlingTeam,
      endReason: summaryEvent.endReason,
      scorecard: summaryEvent.scorecard,
      headline: summaryEvent.headline,
      highlights: summaryEvent.highlights,
      source: summaryEvent.source,
      createdAt: summaryEvent.createdAt,
    });

    for (const client of Array.from(clients)) {
      if (client.closed || client.matchId !== summaryEvent.matchId) {
        continue;
      }
      if (!client.summaryReady) {
        if (client.summaryBuffer.length < 20) {
          client.summaryBuffer.push(summaryEvent);
        }
        continue;
      }
      if (client.sentSummaryIds.has(summaryEvent.id)) {
        continue;
      }
      if (sendNonBallPayload(client, payload)) {
        client.sentSummaryIds.add(summaryEvent.id);
      }
    }
  }

  function handleSummary(summaryEvent) {
    deliverSummary(summaryEvent);
    if (redisBus && summaryEvent?.matchId) {
      void redisBus.publish("summary", summaryEvent);
    }
  }

  function handleRemoteWatchers(payload) {
    if (!payload?.instanceId) {
      return;
    }
    remoteWatchers.set(payload.instanceId, {
      counts: payload.counts || {},
      updatedAt: Date.now(),
    });
  }

  async function handleRedisReconnected() {
    publishLocalWatchers();
    const activeMatchIds = new Set(
      Array.from(clients)
        .filter((c) => !c.closed && c.matchId)
        .map((c) => c.matchId)
    );
    for (const mId of activeMatchIds) {
      if (chatService) {
        try {
          const recentChats = await chatService.getRecentMessages(mId);
          if (Array.isArray(recentChats)) {
            for (const chatMsg of recentChats) {
              deliverChat(chatMsg);
            }
          }
        } catch (err) {
          logger?.warn?.("[ws] Chat reload after Redis reconnect failed:", err?.message || err);
        }
      }
      if (summaryService) {
        try {
          const storedSummaries = await summaryService.getSummariesForMatch(mId);
          if (Array.isArray(storedSummaries)) {
            for (const sum of [...storedSummaries].reverse()) {
              deliverSummary(sum);
            }
          }
        } catch (err) {
          logger?.warn?.("[ws] Summary reload after Redis reconnect failed:", err?.message || err);
        }
      }
      if (predictionService) {
        try {
          const leaderboard = await predictionService.getLeaderboard(mId);
          if (leaderboard !== null) {
            deliverLeaderboard({ matchId: mId, leaderboard });
          }
        } catch {
          // ignore
        }
      }
    }
  }

  async function handleConnection(ws, req) {
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      ws.close(WS_CLOSE_BAD_REQUEST, "Invalid connection URL");
      return;
    }

    const matchId = parseMatchIdParam(url.searchParams);
    if (!matchId) {
      ws.close(WS_CLOSE_BAD_REQUEST, "Query parameter 'matchId' is required");
      return;
    }

    const requestedSince = parseSinceParam(url.searchParams);
    if (requestedSince === null) {
      ws.close(WS_CLOSE_BAD_REQUEST, "Query parameter 'since' must be a non-negative integer");
      return;
    }

    if (!simulator.hasMatch(matchId)) {
      ws.close(WS_CLOSE_NOT_FOUND, "Match not found");
      return;
    }

    const client = {
      ws,
      matchId,
      isAlive: true,
      ready: false,
      chatReady: !chatService,
      summaryReady: !summaryService,
      closed: false,
      buffer: [],
      chatBuffer: [],
      sentChatIds: new Set(),
      summaryBuffer: [],
      sentSummaryIds: new Set(),
      sentCommentarySeqs: new Set(),
      lastSentSeq: 0,
    };

    // Register and start buffering live balls BEFORE querying the database.
    clients.add(client);
    publishLocalWatchers();

    ws.on("pong", () => {
      client.isAlive = true;
    });

    ws.on("close", () => {
      removeClient(client);
    });

    ws.on("error", () => {
      removeClient(client, { terminate: true });
    });

    try {
      const replayQueryStartMs = Date.now();
      let effectiveSince = 0;
      let history = [];
      let source = "db";

      if (typeof simulator.getReplay === "function") {
        const replay = await simulator.getReplay(matchId, requestedSince);
        if (replay === null) {
          history = null;
        } else {
          effectiveSince = replay.effectiveSince;
          history = replay.balls;
          source = replay.source;
        }
      } else if (requestedSince === 0) {
        effectiveSince = 0;
        history = await simulator.getBallsSince(matchId, 0);
      } else {
        const dbLatestSeq =
          typeof simulator.getLatestSeq === "function"
            ? await simulator.getLatestSeq(matchId)
            : simulator.getMatchSummary()?.lastSeq ?? 0;
        effectiveSince =
          requestedSince > dbLatestSeq ? dbLatestSeq : requestedSince;
        if (effectiveSince < dbLatestSeq) {
          history = await simulator.getBallsSince(matchId, effectiveSince);
        }
      }

      client.lastSentSeq = effectiveSince;
      const replayQueryMs = Date.now() - replayQueryStartMs;
      if (client.closed || ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        return;
      }

      if (history === null) {
        removeClient(client, { closeCode: WS_CLOSE_NOT_FOUND, closeReason: "Match not found" });
        return;
      }

      const replaySendStartMs = Date.now();
      for (const ball of history) {
        if (client.closed) {
          return;
        }
        if (ball.seq <= client.lastSentSeq) {
          continue;
        }
        if (!sendPayload(client, JSON.stringify(ball), ball.seq)) {
          return;
        }
      }

      const buffered = client.buffer.sort((a, b) => a.seq - b.seq);
      client.buffer = [];

      for (const ball of buffered) {
        if (client.closed) {
          return;
        }
        if (ball.seq <= client.lastSentSeq) {
          continue;
        }
        if (!sendPayload(client, JSON.stringify(ball), ball.seq)) {
          return;
        }
      }

      client.ready = true;
      const replaySendMs = Date.now() - replaySendStartMs;
      if (typeof logger?.info === "function") {
        logger.info(
          `[ws] replay match=${matchId} source=${source} since=${requestedSince} effectiveSince=${effectiveSince} count=${history.length} buffered=${buffered.length} queryMs=${replayQueryMs} sendMs=${replaySendMs}`
        );
      }

      if (chatService && !client.closed && ws.readyState === WebSocket.OPEN) {
        const recentChats = await chatService.getRecentMessages(matchId);
        if (client.closed || ws.readyState !== WebSocket.OPEN) {
          removeClient(client);
          return;
        }
        if (Array.isArray(recentChats)) {
          for (const chatMsg of recentChats) {
            if (client.closed) return;
            if (client.sentChatIds.has(chatMsg.id)) continue;
            if (sendNonBallPayload(client, JSON.stringify(chatMsg))) {
              client.sentChatIds.add(chatMsg.id);
            }
          }
        }
        for (const bufferedChat of client.chatBuffer) {
          if (client.closed) return;
          if (client.sentChatIds.has(bufferedChat.id)) continue;
          if (sendNonBallPayload(client, JSON.stringify(bufferedChat))) {
            client.sentChatIds.add(bufferedChat.id);
          }
        }
        client.chatBuffer = [];
        client.chatReady = true;
      }

      if (summaryService && !client.closed && ws.readyState === WebSocket.OPEN) {
        const storedSummaries = await summaryService.getSummariesForMatch(matchId);
        if (client.closed || ws.readyState !== WebSocket.OPEN) {
          removeClient(client);
          return;
        }
        if (Array.isArray(storedSummaries)) {
          for (const sum of [...storedSummaries].reverse()) {
            if (client.closed) return;
            if (client.sentSummaryIds.has(sum.id)) continue;
            if (sendNonBallPayload(client, JSON.stringify(sum))) {
              client.sentSummaryIds.add(sum.id);
            }
          }
        }
        for (const bufferedSummary of client.summaryBuffer) {
          if (client.closed) return;
          if (client.sentSummaryIds.has(bufferedSummary.id)) continue;
          if (sendNonBallPayload(client, JSON.stringify(bufferedSummary))) {
            client.sentSummaryIds.add(bufferedSummary.id);
          }
        }
        client.summaryBuffer = [];
        client.summaryReady = true;
      }
    } catch (error) {
      logger.error("WebSocket replay failed:", error?.message || error);
      removeClient(client, { closeCode: 1011, closeReason: "Replay failed" });
    }
  }

  function handleUpgrade(req, socket, head) {
    let pathname;
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== WS_PATH) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  }

  const pingTimer = setInterval(() => {
    for (const client of Array.from(clients)) {
      if (client.closed) {
        continue;
      }
      if (!client.isAlive) {
        removeClient(client, { terminate: true });
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        removeClient(client, { terminate: true });
      }
    }
  }, pingIntervalMs);

  if (typeof pingTimer.unref === "function") {
    pingTimer.unref();
  }

  const watcherSyncTimer = redisBus
    ? setInterval(publishLocalWatchers, 5000)
    : null;
  if (watcherSyncTimer && typeof watcherSyncTimer.unref === "function") {
    watcherSyncTimer.unref();
  }

  wss.on("connection", handleConnection);
  server.on("upgrade", handleUpgrade);
  simulator.on("ball", handleBall);
  if (predictionService) {
    predictionService.on("leaderboard", handleLeaderboard);
  }
  if (chatService) {
    chatService.on("chat", handleChat);
  }
  if (commentaryService) {
    commentaryService.on("commentary", handleCommentary);
  }
  if (summaryService) {
    summaryService.on("summary", handleSummary);
  }
  if (redisBus) {
    redisBus.on("leaderboard", deliverLeaderboard);
    redisBus.on("chat", deliverChat);
    redisBus.on("commentary", deliverCommentary);
    redisBus.on("summary", deliverSummary);
    redisBus.on("watchers", handleRemoteWatchers);
    redisBus.on("reconnected", handleRedisReconnected);
  }

  function close() {
    clearInterval(pingTimer);
    if (watcherSyncTimer) {
      clearInterval(watcherSyncTimer);
    }
    server.off("upgrade", handleUpgrade);
    simulator.off("ball", handleBall);
    if (predictionService) {
      predictionService.off("leaderboard", handleLeaderboard);
    }
    if (chatService) {
      chatService.off("chat", handleChat);
    }
    if (commentaryService) {
      commentaryService.off("commentary", handleCommentary);
    }
    if (summaryService) {
      summaryService.off("summary", handleSummary);
    }
    if (redisBus) {
      redisBus.off("leaderboard", deliverLeaderboard);
      redisBus.off("chat", deliverChat);
      redisBus.off("commentary", deliverCommentary);
      redisBus.off("summary", deliverSummary);
      redisBus.off("watchers", handleRemoteWatchers);
      redisBus.off("reconnected", handleRedisReconnected);
    }

    for (const client of Array.from(clients)) {
      removeClient(client, { terminate: true });
    }

    return new Promise((resolve) => {
      wss.close(() => resolve());
    });
  }

  function getClientCount(matchId = null, { includeRemote = false } = {}) {
    let count = 0;
    for (const client of clients) {
      if (!client.closed && (!matchId || client.matchId === matchId)) {
        count += 1;
      }
    }
    if (includeRemote && redisBus) {
      const now = Date.now();
      for (const [id, entry] of remoteWatchers.entries()) {
        if (now - entry.updatedAt > 15_000) {
          remoteWatchers.delete(id);
          continue;
        }
        if (!matchId) {
          for (const v of Object.values(entry.counts || {})) {
            count += v;
          }
        } else {
          count += entry.counts?.[matchId] || 0;
        }
      }
    }
    return count;
  }

  return {
    wss,
    close,
    getClientCount,
  };
}
