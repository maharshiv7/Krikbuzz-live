import WebSocket from "ws";

const rawServerUrl = process.argv[2];
if (!rawServerUrl) {
  console.error("Usage: node scripts/load-test.js <serverUrl>");
  console.error("Example: node scripts/load-test.js http://localhost:4000");
  process.exit(1);
}

const TOTAL_CLIENTS = Number(process.env.CLIENTS || 50);
const RECONNECT_CLIENTS = Number(process.env.RECONNECT_CLIENTS || 15);
const MATCH_ID = process.env.MATCH_ID || "demo";
const BALLS_BEFORE_DISCONNECT = Number(process.env.BALLS_BEFORE_DISCONNECT || 2);
const OFFLINE_MS = Number(process.env.OFFLINE_MS || 3400);
const BALLS_AFTER_RECONNECT = Number(process.env.BALLS_AFTER_RECONNECT || 2);
const MAX_ALLOWED_GAP_MS = 1000;
const OVERALL_TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 60_000);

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

async function main() {
  const { originHttp, originWs } = normalizeUrls(rawServerUrl);
  const startSeq = await fetchCurrentSeq(originHttp);

  console.log(
    `Starting load test against ${originWs} (match="${MATCH_ID}", startSeq=${startSeq}, clients=${TOTAL_CLIENTS}, reconnecting=${RECONNECT_CLIENTS})`
  );

  const clientStates = Array.from({ length: TOTAL_CLIENTS }, (_, index) => ({
    id: index,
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
    // Track offline seq window so catch-up replay does not skew live fanout gap.
    disconnectedAtSeq: null,
    reconnectedReplayUntilSeq: null,
    liveArrivals: new Map(),
  }));

  let maxObservedSeq = startSeq;
  let disconnectTriggered = false;
  let reconnectCompletedAtSeq = null;
  let testDone = false;
  let doneResolve;
  const donePromise = new Promise((resolve) => {
    doneResolve = resolve;
  });

  const liveFanout = new Map(); // seq -> { first: number, last: number, count: number }

  function recordLiveArrival(seq, ts) {
    const entry = liveFanout.get(seq);
    if (!entry) {
      liveFanout.set(seq, { first: ts, last: ts, count: 1 });
    } else {
      entry.first = Math.min(entry.first, ts);
      entry.last = Math.max(entry.last, ts);
      entry.count += 1;
    }
  }

  function maybeFinish() {
    if (testDone || reconnectCompletedAtSeq === null) {
      return;
    }
    const targetEndSeq = reconnectCompletedAtSeq + BALLS_AFTER_RECONNECT;
    if (maxObservedSeq < targetEndSeq) {
      return;
    }
    const allCaughtUp = clientStates.every((c) => !c.offline && c.lastSeq >= targetEndSeq);
    if (allCaughtUp) {
      testDone = true;
      doneResolve(targetEndSeq);
    }
  }

  function openClient(client, sinceSeq, isReconnect = false) {
    const url = `${originWs}/ws?matchId=${encodeURIComponent(MATCH_ID)}&since=${sinceSeq}`;
    const ws = new WebSocket(url);
    client.ws = ws;

    ws.on("open", () => {
      if (isReconnect) {
        client.offline = false;
        client.reconnecting = false;
        client.reconnected = true;
        client.reconnectedReplayUntilSeq = maxObservedSeq;
      }
    });

    ws.on("message", (data) => {
      const receivedAt = Date.now();
      let ball;
      try {
        ball = JSON.parse(data.toString("utf8"));
      } catch {
        client.errors += 1;
        return;
      }

      if (ball?.type !== "ball" || !Number.isInteger(ball.seq)) {
        client.errors += 1;
        return;
      }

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
      if (!isCatchUpReplay) {
        client.liveArrivals.set(seq, receivedAt);
        recordLiveArrival(seq, receivedAt);
      }

      if (!disconnectTriggered && maxObservedSeq >= startSeq + BALLS_BEFORE_DISCONNECT) {
        disconnectTriggered = true;
        triggerReconnectWave();
      }

      maybeFinish();
    });

    ws.on("error", () => {
      if (!testDone) {
        client.errors += 1;
      }
    });

    ws.on("close", (code) => {
      if (testDone || client.reconnecting) {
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
      client.disconnectedAtSeq = client.lastSeq;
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

    // Wait briefly for reconnect handshakes to settle, then mark target seq.
    const waitDeadline = Date.now() + 5000;
    while (Date.now() < waitDeadline && victims.some((c) => !c.reconnected)) {
      await sleep(50);
    }
    reconnectCompletedAtSeq = maxObservedSeq;
    maybeFinish();
  }

  for (const client of clientStates) {
    openClient(client, startSeq, false);
  }

  const timeoutHandle = setTimeout(() => {
    if (!testDone) {
      testDone = true;
      doneResolve(null);
    }
  }, OVERALL_TIMEOUT_MS);

  const targetEndSeq = await donePromise;
  clearTimeout(timeoutHandle);

  // Brief grace period to surface any late duplicate/out-of-order messages.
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

  let maxGapMs = 0;
  let maxGapSeq = null;
  for (const seq of expectedSeqs) {
    const stats = liveFanout.get(seq);
    if (!stats || stats.count === 0) {
      continue;
    }
    const gap = stats.last - stats.first;
    if (gap > maxGapMs) {
      maxGapMs = gap;
      maxGapSeq = seq;
    }
  }

  const timedOut = targetEndSeq === null;
  const passed =
    !timedOut &&
    expectedSeqs.length > 0 &&
    totalErrors === 0 &&
    totalMissing === 0 &&
    totalDuplicates === 0 &&
    totalOutOfOrder === 0 &&
    maxGapMs <= MAX_ALLOWED_GAP_MS;

  console.log("\n=== WebSocket Load Test Report ===");
  console.log(`Clients:          ${TOTAL_CLIENTS} (${RECONNECT_CLIENTS} disconnected & reconnected)`);
  console.log(`Seq range:        ${startSeq + 1}..${endSeq} (${expectedSeqs.length} balls)`);
  console.log(`Timed out:        ${timedOut}`);
  console.log(`Missing balls:    ${totalMissing}`);
  console.log(`Duplicate balls:  ${totalDuplicates}`);
  console.log(`Out-of-order:     ${totalOutOfOrder}`);
  console.log(`Errors:           ${totalErrors}`);
  console.log(
    `Max fanout gap:   ${maxGapMs} ms${maxGapSeq !== null ? ` (seq ${maxGapSeq})` : ""} (limit ${MAX_ALLOWED_GAP_MS} ms)`
  );
  console.log(`Result:           ${passed ? "PASS" : "FAIL"}`);

  process.exit(passed ? 0 : 1);
}

main().catch((error) => {
  console.error("Load test failed:", error.message);
  process.exit(1);
});
