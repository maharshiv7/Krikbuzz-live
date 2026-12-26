import WebSocket from "ws";

function parseCliArgs(argv) {
  const serverUrls = [];
  let durationSec = null;
  let failover = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--duration") {
      const next = argv[i + 1];
      durationSec = Number(next);
      i += 1;
    } else if (arg.startsWith("--duration=")) {
      durationSec = Number(arg.slice("--duration=".length));
    } else if (arg === "--failover") {
      failover = true;
    } else if (!arg.startsWith("-")) {
      serverUrls.push(arg);
    }
  }

  return { serverUrls, durationSec, failover };
}

const { serverUrls: rawServerUrls, durationSec, failover } = parseCliArgs(
  process.argv.slice(2)
);
if (rawServerUrls.length === 0) {
  console.error(
    "Usage: node scripts/load-test.js <serverUrl1> [serverUrl2 ...] [--duration <seconds>] [--failover]"
  );
  console.error(
    "Example: node scripts/load-test.js http://localhost:4001 http://localhost:4002 --duration 20"
  );
  process.exit(1);
}

if (durationSec !== null && (!Number.isFinite(durationSec) || durationSec <= 0)) {
  console.error("Invalid --duration value. Must be a positive number of seconds.");
  process.exit(1);
}

const TOTAL_CLIENTS = Number(process.env.CLIENTS || 50);
const RECONNECT_CLIENTS = Number(process.env.RECONNECT_CLIENTS || 15);
const MATCH_ID = process.env.MATCH_ID || "demo";
const BALLS_BEFORE_DISCONNECT = Number(process.env.BALLS_BEFORE_DISCONNECT || 2);
const OFFLINE_MS = Number(process.env.OFFLINE_MS || 3400);
const BALLS_AFTER_RECONNECT = Number(process.env.BALLS_AFTER_RECONNECT || 2);
const MAX_ALLOWED_GAP_MS = 1000;
const DURATION_MS = durationSec !== null ? durationSec * 1000 : null;
const OVERALL_TIMEOUT_MS = DURATION_MS
  ? DURATION_MS + 30_000
  : Number(process.env.TIMEOUT_MS || 60_000);

function normalizeUrls(input) {
  const parsed = new URL(input);
  if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  const httpProtocol = parsed.protocol === "wss:" || parsed.protocol === "https:" ? "https:" : "http:";
  const wsProtocol = httpProtocol === "https:" ? "wss:" : "ws:";
  const originHttp = `${httpProtocol}//${parsed.host}`;
  const originWs = `${wsProtocol}//${parsed.host}`;
  return { originHttp, originWs };
}

async function fetchCurrentSeq(originHttp) {
  const res = await fetch(`${originHttp}/api/matches`);
  if (!res.ok) {
    throw new Error(`Failed to fetch /api/matches: HTTP ${res.status}`);
  }
  const data = await res.json();
  const match = data.matches?.find((m) => m.id === MATCH_ID);
  if (!match) {
    throw new Error(`Match "${MATCH_ID}" not found on ${originHttp}/api/matches`);
  }
  return match.lastSeq ?? 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeNumbers(values) {
  if (values.length === 0) {
    return { min: 0, p50: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    min: sorted[0],
    p50: sorted[Math.floor(sorted.length / 2)],
    max: sorted[sorted.length - 1],
  };
}

async function main() {
  const targets = rawServerUrls.map(normalizeUrls);
  const seqCandidates = await Promise.all(targets.map((t) => fetchCurrentSeq(t.originHttp)));
  const startSeq = Math.max(...seqCandidates);
  const testStartMs = Date.now();

  console.log(
    `Starting load test against ${targets.map((t) => t.originWs).join(", ")} (match="${MATCH_ID}", startSeq=${startSeq}, clients=${TOTAL_CLIENTS}, reconnecting=${RECONNECT_CLIENTS}${
      DURATION_MS ? `, duration=${durationSec}s` : ""
    }${failover ? ", failover=enabled" : ""})`
  );

  const clientStates = Array.from({ length: TOTAL_CLIENTS }, (_, index) => ({
    id: index,
    serverIdx: index % targets.length,
    willReconnect: index < RECONNECT_CLIENTS,
    reconnecting: false,
    reconnected: false,
    offline: false,
    ws: null,
    seen: new Map(),
    lastSeq: startSeq,
    prevReceivedSeq: null,
    duplicates: 0,
    outOfOrder: 0,
    errors: 0,
    failoverCount: 0,
    initialConnectStartMs: null,
    initialOpenedAtMs: null,
    initialConnectMs: null,
    reconnectStartMs: null,
    reconnectOpenedAtMs: null,
    reconnectConnectMs: null,
    reconnectCatchupMs: null,
    reconnectedReplayUntilSeq: null,
    arrivals: new Map(),
  }));

  let maxObservedSeq = startSeq;
  let disconnectTriggered = false;
  let reconnectCompletedAtSeq = null;
  let durationElapsed = DURATION_MS === null;
  let testDone = false;
  let doneResolve;
  const donePromise = new Promise((resolve) => {
    doneResolve = resolve;
  });

  function maybeFinish() {
    if (testDone || reconnectCompletedAtSeq === null || !durationElapsed) {
      return;
    }
    const targetEndSeq = Math.max(
      maxObservedSeq,
      reconnectCompletedAtSeq + BALLS_AFTER_RECONNECT
    );
    const allCaughtUp = clientStates.every((c) => !c.offline && c.lastSeq >= targetEndSeq);
    if (allCaughtUp) {
      testDone = true;
      doneResolve(targetEndSeq);
    }
  }

  function openClient(client, sinceSeq, isReconnect = false) {
    const target = targets[client.serverIdx];
    const url = `${target.originWs}/ws?matchId=${encodeURIComponent(MATCH_ID)}&since=${sinceSeq}`;
    const connectStartMs = Date.now();
    if (isReconnect) {
      client.reconnectStartMs = connectStartMs;
    } else {
      client.initialConnectStartMs = connectStartMs;
    }

    const ws = new WebSocket(url);
    client.ws = ws;

    ws.on("open", () => {
      const openedAtMs = Date.now();
      if (isReconnect) {
        client.offline = false;
        client.reconnecting = false;
        client.reconnected = true;
        client.reconnectOpenedAtMs = openedAtMs;
        client.reconnectConnectMs = openedAtMs - client.reconnectStartMs;
        client.reconnectedReplayUntilSeq = maxObservedSeq;
      } else {
        client.initialOpenedAtMs = openedAtMs;
        client.initialConnectMs = openedAtMs - client.initialConnectStartMs;
      }
    });

    ws.on("message", (data) => {
      const receivedAt = Date.now();
      let msg;
      try {
        msg = JSON.parse(data.toString("utf8"));
      } catch {
        client.errors += 1;
        return;
      }

      // Skip valid non-ball channel events (M4 leaderboard, M5 chat, M6 commentary, G2 summary)
      // while validating they do not carry a ball seq.
      if (
        msg?.type === "leaderboard" ||
        msg?.type === "chat" ||
        msg?.type === "commentary" ||
        msg?.type === "summary"
      ) {
        if (msg.seq !== undefined) {
          client.errors += 1;
        }
        return;
      }

      if (msg?.type !== "ball" || !Number.isInteger(msg.seq)) {
        client.errors += 1;
        return;
      }

      const ball = msg;

      const seq = ball.seq;
      const seenCount = (client.seen.get(seq) || 0) + 1;
      client.seen.set(seq, seenCount);
      if (seenCount > 1) {
        client.duplicates += 1;
      }

      if (client.prevReceivedSeq !== null && seq <= client.prevReceivedSeq) {
        client.outOfOrder += 1;
      }
      client.prevReceivedSeq = seq;

      if (seq > client.lastSeq) {
        client.lastSeq = seq;
      }
      if (seq > maxObservedSeq) {
        maxObservedSeq = seq;
      }

      const isCatchUpReplay =
        client.reconnectedReplayUntilSeq !== null && seq <= client.reconnectedReplayUntilSeq;

      if (
        isCatchUpReplay &&
        client.reconnectOpenedAtMs !== null &&
        seq === client.reconnectedReplayUntilSeq
      ) {
        client.reconnectCatchupMs = receivedAt - client.reconnectOpenedAtMs;
      }

      if (!client.arrivals.has(seq)) {
        const currentOpenedAt = client.reconnected
          ? client.reconnectOpenedAtMs
          : client.initialOpenedAtMs;
        client.arrivals.set(seq, {
          ts: receivedAt,
          openedAtMs: currentOpenedAt,
          isReconnectReplay: isCatchUpReplay,
        });
      }

      if (!disconnectTriggered && maxObservedSeq >= startSeq + BALLS_BEFORE_DISCONNECT) {
        disconnectTriggered = true;
        triggerReconnectWave();
      }

      maybeFinish();
    });

    ws.on("error", () => {
      if (!testDone && !failover) {
        client.errors += 1;
      }
    });

    ws.on("close", (code) => {
      if (testDone || ws !== client.ws) {
        return;
      }
      if (failover && targets.length > 1) {
        client.failoverCount += 1;
        client.serverIdx = (client.serverIdx + 1) % targets.length;
        setTimeout(() => {
          if (!testDone) {
            openClient(client, client.lastSeq, true);
          }
        }, 150);
        return;
      }
      if (client.reconnecting) {
        return;
      }
      if (code !== 1000 && code !== 1005) {
        client.errors += 1;
      }
    });
  }

  async function triggerReconnectWave() {
    const victims = clientStates.filter((c) => c.willReconnect);
    for (const client of victims) {
      client.reconnecting = true;
      client.offline = true;
      if (client.ws) {
        client.ws.removeAllListeners();
        client.ws.on("error", () => {});
        client.ws.close(1000, "Simulated disconnect");
      }
    }

    await sleep(OFFLINE_MS);
    if (testDone) {
      return;
    }

    for (const client of victims) {
      openClient(client, client.lastSeq, true);
    }

    const waitDeadline = Date.now() + 10_000;
    while (Date.now() < waitDeadline && victims.some((c) => !c.reconnected)) {
      await sleep(50);
    }
    reconnectCompletedAtSeq = maxObservedSeq;
    maybeFinish();
  }

  for (const client of clientStates) {
    openClient(client, startSeq, false);
  }

  if (DURATION_MS !== null) {
    setTimeout(() => {
      durationElapsed = true;
      maybeFinish();
    }, DURATION_MS).unref?.();
  }

  const timeoutHandle = setTimeout(() => {
    if (!testDone) {
      testDone = true;
      doneResolve(null);
    }
  }, OVERALL_TIMEOUT_MS);

  const targetEndSeq = await donePromise;
  clearTimeout(timeoutHandle);

  await sleep(400);

  for (const client of clientStates) {
    try {
      client.ws?.close(1000, "Load test complete");
    } catch {
      // ignore close errors
    }
  }

  const endSeq = targetEndSeq ?? maxObservedSeq;
  const expectedSeqs = [];
  for (let seq = startSeq + 1; seq <= endSeq; seq += 1) {
    expectedSeqs.push(seq);
  }

  let totalMissing = 0;
  let totalDuplicates = 0;
  let totalOutOfOrder = 0;
  let totalErrors = 0;

  for (const client of clientStates) {
    totalDuplicates += client.duplicates;
    totalOutOfOrder += client.outOfOrder;
    totalErrors += client.errors;
    for (const seq of expectedSeqs) {
      if (!client.seen.has(seq)) {
        totalMissing += 1;
      }
    }
  }

  let maxLiveGapMs = 0;
  let maxLiveGapSeq = null;
  const seqRows = [];

  for (const seq of expectedSeqs) {
    const entries = [];
    for (const client of clientStates) {
      const arr = client.arrivals.get(seq);
      if (arr) {
        entries.push({ clientId: client.id, ...arr });
      }
    }

    if (entries.length === 0) {
      continue;
    }

    const firstAllTs = Math.min(...entries.map((e) => e.ts));
    const lastAllTs = Math.max(...entries.map((e) => e.ts));

    // A live ball counts only for clients already open when it was first broadcast
    // and not catching up from a reconnect replay.
    const liveEntries = entries.filter(
      (e) => !e.isReconnectReplay && e.openedAtMs !== null && e.openedAtMs <= firstAllTs
    );
    const replayEntries = entries.filter((e) => !liveEntries.includes(e));

    const liveGapMs =
      liveEntries.length > 0
        ? Math.max(...liveEntries.map((e) => e.ts)) - Math.min(...liveEntries.map((e) => e.ts))
        : 0;
    const allGapMs = lastAllTs - firstAllTs;

    if (liveGapMs > maxLiveGapMs) {
      maxLiveGapMs = liveGapMs;
      maxLiveGapSeq = seq;
    }

    seqRows.push({
      seq,
      liveCount: liveEntries.length,
      replayCount: replayEntries.length,
      liveGapMs,
      allGapMs,
    });
  }

  const initialConnectStats = summarizeNumbers(
    clientStates.map((c) => c.initialConnectMs).filter((v) => v !== null)
  );
  const reconnectConnectStats = summarizeNumbers(
    clientStates.map((c) => c.reconnectConnectMs).filter((v) => v !== null)
  );
  const reconnectCatchupStats = summarizeNumbers(
    clientStates.map((c) => c.reconnectCatchupMs).filter((v) => v !== null)
  );

  const timedOut = targetEndSeq === null;
  const passed =
    !timedOut &&
    expectedSeqs.length > 0 &&
    totalErrors === 0 &&
    totalMissing === 0 &&
    totalDuplicates === 0 &&
    totalOutOfOrder === 0 &&
    maxLiveGapMs <= MAX_ALLOWED_GAP_MS;

  console.log("\n=== Client Connect & Replay Timing ===");
  console.log(
    `Initial connect ms:    min=${initialConnectStats.min} p50=${initialConnectStats.p50} max=${initialConnectStats.max}`
  );
  console.log(
    `Reconnect connect ms:  min=${reconnectConnectStats.min} p50=${reconnectConnectStats.p50} max=${reconnectConnectStats.max}`
  );
  console.log(
    `Reconnect replay ms:   min=${reconnectCatchupStats.min} p50=${reconnectCatchupStats.p50} max=${reconnectCatchupStats.max}`
  );

  console.log("\n=== Per-Seq Breakdown ===");
  for (const row of seqRows) {
    console.log(
      `seq=${row.seq} live=${row.liveCount} replay=${row.replayCount} liveGapMs=${row.liveGapMs} allGapMs=${row.allGapMs}`
    );
  }

  console.log("\n=== WebSocket Load Test Report ===");
  console.log(`Elapsed:          ${Math.round((Date.now() - testStartMs) / 1000)} s`);
  console.log(`Targets:          ${targets.map((t) => t.originWs).join(" | ")}`);
  console.log(`Clients:          ${TOTAL_CLIENTS} (${RECONNECT_CLIENTS} disconnected & reconnected)`);
  console.log(`Seq range:        ${startSeq + 1}..${endSeq} (${expectedSeqs.length} balls)`);
  console.log(`Timed out:        ${timedOut}`);
  console.log(`Missing balls:    ${totalMissing}`);
  console.log(`Duplicate balls:  ${totalDuplicates}`);
  console.log(`Out-of-order:     ${totalOutOfOrder}`);
  console.log(`Errors:           ${totalErrors}`);
  console.log(
    `Max live gap:     ${maxLiveGapMs} ms${maxLiveGapSeq !== null ? ` (seq ${maxLiveGapSeq})` : ""} (limit ${MAX_ALLOWED_GAP_MS} ms)`
  );
  console.log(`Result:           ${passed ? "PASS" : "FAIL"}`);

  process.exit(passed ? 0 : 1);
}

main().catch((error) => {
  console.error("Load test failed:", error.message);
  process.exit(1);
});
