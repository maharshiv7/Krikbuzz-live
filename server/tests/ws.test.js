import http from "node:http";
import WebSocket from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { Ball } from "../src/models/Ball.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID } from "../src/simulator/teams.js";
import {
  WS_CLOSE_BAD_REQUEST,
  WS_CLOSE_NOT_FOUND,
  attachWebSocketServer,
} from "../src/ws/wsServer.js";
import { clearTestBalls, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-ws-milestone-3";

let simulator;
let server;
let wsHub;
let baseWsUrl;
const openSockets = [];

function trackSocket(ws) {
  openSockets.push(ws);
  return ws;
}

function connectWs(query = "") {
  const ws = trackSocket(new WebSocket(`${baseWsUrl}/ws${query}`));
  return ws;
}

function waitForOpen(ws) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) {
      return resolve();
    }
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      ws.off("open", onOpen);
      ws.off("error", onError);
    };
    ws.on("open", onOpen);
    ws.on("error", onError);
  });
}

function waitForClose(ws) {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) {
      return resolve({ code: 1006, reason: "" });
    }
    ws.once("close", (code, reasonBuf) => {
      resolve({ code, reason: reasonBuf.toString("utf8") });
    });
  });
}

function createMessageCollector(ws) {
  const messages = [];
  const waiters = [];

  ws.on("message", (data) => {
    const parsed = JSON.parse(data.toString("utf8"));
    messages.push(parsed);
    while (waiters.length > 0 && messages.length >= waiters[0].count) {
      waiters.shift().resolve(messages.slice());
    }
  });

  return {
    messages,
    waitForCount(count, timeoutMs = 5000) {
      if (messages.length >= count) {
        return Promise.resolve(messages.slice());
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for ${count} messages (got ${messages.length})`));
        }, timeoutMs);
        waiters.push({
          count,
          resolve: (snapshot) => {
            clearTimeout(timer);
            resolve(snapshot);
          },
        });
      });
    },
  };
}

async function waitUntil(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for condition");
}

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  await clearTestBalls();

  simulator = new MatchSimulator({
    matchId: DEMO_MATCH_ID,
    rng: () => 0.5,
  });
  await simulator.init();

  const app = createApp({ jwtSecret: TEST_JWT_SECRET, simulator });
  server = http.createServer(app);
  wsHub = attachWebSocketServer({
    server,
    simulator,
    pingIntervalMs: 60_000,
    logger: { error: vi.fn() },
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  baseWsUrl = `ws://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
  while (openSockets.length > 0) {
    const ws = openSockets.pop();
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate();
    }
  }
  simulator.stop();
  await wsHub.close();
  await new Promise((resolve) => server.close(resolve));
});

afterAll(async () => {
  await clearTestBalls();
  await disconnectTestDb();
});

describe("WebSocket feed (/ws)", () => {
  it("replays stored balls with missing since (defaults to 0) and then streams live balls without auth", async () => {
    await simulator.simulateNextBall({ batterRuns: 1 });
    await simulator.simulateNextBall({ batterRuns: 4 });

    const ws = connectWs("?matchId=demo");
    const collector = createMessageCollector(ws);
    await waitForOpen(ws);

    const replayed = await collector.waitForCount(2);
    expect(replayed.map((b) => b.seq)).toEqual([1, 2]);
    expect(replayed[0]).toMatchObject({
      type: "ball",
      matchId: "demo",
      seq: 1,
      batterRuns: 1,
    });

    await simulator.simulateNextBall({ batterRuns: 6 });
    const withLive = await collector.waitForCount(3);
    expect(withLive.map((b) => b.seq)).toEqual([1, 2, 3]);
    expect(withLive[2].batterRuns).toBe(6);
  });

  it("replays only missed balls after reconnect with since=<lastSeq> and continues live", async () => {
    await simulator.simulateNextBall({ batterRuns: 1 });
    await simulator.simulateNextBall({ batterRuns: 2 });

    const firstWs = connectWs("?matchId=demo&since=0");
    const firstCollector = createMessageCollector(firstWs);
    await waitForOpen(firstWs);
    await firstCollector.waitForCount(2);

    const lastSeq = firstCollector.messages.at(-1).seq;
    firstWs.close();
    await waitForClose(firstWs);

    // Bowl two balls while the client is offline.
    await simulator.simulateNextBall({ batterRuns: 0 });
    await simulator.simulateNextBall({ batterRuns: 4 });

    const reconnectWs = connectWs(`?matchId=demo&since=${lastSeq}`);
    const reconnectCollector = createMessageCollector(reconnectWs);
    await waitForOpen(reconnectWs);

    const caughtUp = await reconnectCollector.waitForCount(2);
    expect(caughtUp.map((b) => b.seq)).toEqual([3, 4]);

    await simulator.simulateNextBall({ batterRuns: 1 });
    const all = await reconnectCollector.waitForCount(3);
    expect(all.map((b) => b.seq)).toEqual([3, 4, 5]);
  });

  it("delivers balls arriving during DB replay with zero gaps and zero duplicates", async () => {
    await simulator.simulateNextBall({ batterRuns: 1 });
    await simulator.simulateNextBall({ batterRuns: 2 });

    const originalGetBallsSince = simulator.getBallsSince.bind(simulator);
    simulator._cacheInitialized = false;
    let releaseReplay;
    const replayGate = new Promise((resolve) => {
      releaseReplay = resolve;
    });
    let replayStartedResolve;
    const replayStarted = new Promise((resolve) => {
      replayStartedResolve = resolve;
    });

    const spy = vi.spyOn(simulator, "getBallsSince").mockImplementationOnce(async (id, since) => {
      const history = await originalGetBallsSince(id, since);
      replayStartedResolve();
      await replayGate;
      // Intentionally return history that ALSO overlaps with live ball 3 to test dedupe.
      const withOverlap = await originalGetBallsSince(id, since);
      return withOverlap.length > history.length ? withOverlap : history;
    });

    const ws = connectWs("?matchId=demo&since=0");
    const collector = createMessageCollector(ws);
    await waitForOpen(ws);
    await replayStarted;

    // Bowl ball 3 and ball 4 while replay DB call is still in flight.
    await simulator.simulateNextBall({ batterRuns: 4 });
    await simulator.simulateNextBall({ batterRuns: 6 });

    releaseReplay();

    const received = await collector.waitForCount(4);
    await new Promise((r) => setTimeout(r, 100));

    expect(collector.messages.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    expect(received.every((b) => b.type === "ball" && Number.isInteger(b.seq))).toBe(true);
    spy.mockRestore();
  });

  it("clamps since higher than latest seq to latest so future live balls still arrive", async () => {
    await simulator.simulateNextBall({ batterRuns: 1 });
    await simulator.simulateNextBall({ batterRuns: 2 });

    const ws = connectWs("?matchId=demo&since=999");
    const collector = createMessageCollector(ws);
    await waitForOpen(ws);

    // Wait a moment to ensure old history balls 1 & 2 are NOT replayed.
    await new Promise((r) => setTimeout(r, 120));
    expect(collector.messages).toHaveLength(0);

    await simulator.simulateNextBall({ batterRuns: 4 });
    const received = await collector.waitForCount(1);
    expect(received.map((b) => b.seq)).toEqual([3]);
  });

  it("clamps since against DB latest seq (not stale memory) so reconnecting clients never get duplicates", async () => {
    // Seed 5 balls via a separate simulator so the WS simulator's in-memory lastSeq is stale (0).
    const writerSim = new MatchSimulator({ matchId: DEMO_MATCH_ID, useLock: false, rng: () => 0.5 });
    await writerSim.init();
    for (let i = 0; i < 5; i += 1) {
      await writerSim.simulateNextBall({ batterRuns: 1 });
    }

    expect(simulator.getMatchSummary().lastSeq).toBe(0);

    const ws = connectWs("?matchId=demo&since=3");
    const collector = createMessageCollector(ws);
    await waitForOpen(ws);

    const replayed = await collector.waitForCount(2);
    await new Promise((r) => setTimeout(r, 100));
    expect(collector.messages.map((b) => b.seq)).toEqual([4, 5]);
    expect(replayed.map((b) => b.seq)).toEqual([4, 5]);
  });

  it("standby instance without the lock forwards new balls in order to its WS clients within 1s", async () => {
    const primarySim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      leaseMs: 5000,
      rng: () => 0.5,
    });
    const standbySim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      leaseMs: 5000,
      intervalMs: 2500,
      standbyPollMs: 150,
      rng: () => 0.5,
    });
    await Promise.all([primarySim.init(), standbySim.init()]);
    expect(await primarySim.acquireOrRenewLease()).toBe(true);

    const standbyApp = createApp({ jwtSecret: TEST_JWT_SECRET, simulator: standbySim });
    const standbyServer = http.createServer(standbyApp);
    const standbyHub = attachWebSocketServer({
      server: standbyServer,
      simulator: standbySim,
      pingIntervalMs: 60_000,
      logger: { error: vi.fn() },
    });
    await new Promise((r) => standbyServer.listen(0, "127.0.0.1", r));
    const standbyPort = standbyServer.address().port;

    standbySim.start();

    try {
      const ws = trackSocket(new WebSocket(`ws://127.0.0.1:${standbyPort}/ws?matchId=demo&since=0`));
      const arrivalTimes = new Map();
      const collector = createMessageCollector(ws);
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8"));
        arrivalTimes.set(msg.seq, Date.now());
      });
      await waitForOpen(ws);

      const bowlTimes = new Map();
      for (let i = 1; i <= 3; i += 1) {
        const res = await primarySim.simulateNextBall({ batterRuns: i });
        bowlTimes.set(res.ball.seq, Date.now());
        await new Promise((r) => setTimeout(r, 250));
      }

      const received = await collector.waitForCount(3, 4000);
      expect(received.map((b) => b.seq)).toEqual([1, 2, 3]);

      for (const seq of [1, 2, 3]) {
        const latency = arrivalTimes.get(seq) - bowlTimes.get(seq);
        expect(latency).toBeLessThan(1000);
      }
    } finally {
      await standbySim.stop();
      await standbyHub.close();
      await new Promise((r) => standbyServer.close(r));
      await primarySim.stop();
    }
  });

  it("delivers every ball exactly once in order even when GET /api/matches and concurrent syncs run on standby", async () => {
    const primarySim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      leaseMs: 5000,
      rng: () => 0.5,
    });
    const standbySim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      leaseMs: 5000,
      intervalMs: 2500,
      standbyPollMs: 300,
      rng: () => 0.5,
    });
    await Promise.all([primarySim.init(), standbySim.init()]);
    expect(await primarySim.acquireOrRenewLease()).toBe(true);

    const standbyApp = createApp({ jwtSecret: TEST_JWT_SECRET, simulator: standbySim });
    const standbyServer = http.createServer(standbyApp);
    const standbyHub = attachWebSocketServer({
      server: standbyServer,
      simulator: standbySim,
      pingIntervalMs: 60_000,
      logger: { error: vi.fn() },
    });
    await new Promise((r) => standbyServer.listen(0, "127.0.0.1", r));
    const standbyPort = standbyServer.address().port;
    const standbyHttpBase = `http://127.0.0.1:${standbyPort}`;

    try {
      const ws = trackSocket(
        new WebSocket(`ws://127.0.0.1:${standbyPort}/ws?matchId=demo&since=0`)
      );
      const collector = createMessageCollector(ws);
      await waitForOpen(ws);

      // Primary bowls ball 1, then GET /api/matches + concurrent syncs hit standby BEFORE standby poll.
      await primarySim.simulateNextBall({ batterRuns: 1 });

      const [matchesRes1, matchesRes2] = await Promise.all([
        fetch(`${standbyHttpBase}/api/matches`),
        fetch(`${standbyHttpBase}/api/matches`),
        standbySim.syncFromDbIfBehind(),
      ]);
      expect(matchesRes1.status).toBe(200);
      expect(matchesRes2.status).toBe(200);
      const matchesJson = await matchesRes1.json();
      expect(matchesJson.matches[0].lastSeq).toBe(1);

      // Now start standby polling and bowl ball 2 + concurrent GET /api/matches.
      standbySim.start();
      await primarySim.simulateNextBall({ batterRuns: 4 });
      await Promise.all([
        fetch(`${standbyHttpBase}/api/matches`),
        standbySim.syncFromDbIfBehind(),
      ]);
      await primarySim.simulateNextBall({ batterRuns: 6 });

      const received = await collector.waitForCount(3, 4000);
      await new Promise((r) => setTimeout(r, 400));

      // Exactly 3 balls, strictly [1, 2, 3], zero duplicates, zero skips.
      expect(collector.messages.map((b) => b.seq)).toEqual([1, 2, 3]);
      expect(received.map((b) => b.seq)).toEqual([1, 2, 3]);
    } finally {
      await standbySim.stop();
      await standbyHub.close();
      await new Promise((r) => standbyServer.close(r));
      await primarySim.stop();
    }
  });

  it("serves recent WS replays from cache without DB queries and falls back to DB when since is older, even if live balls arrive mid-fallback", async () => {
    await wsHub.close();
    simulator.stop();

    const cachedSim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      recentCacheSize: 3,
      useLock: false,
      rng: () => 0.5,
    });
    await cachedSim.init();

    const cachedApp = createApp({ jwtSecret: TEST_JWT_SECRET, simulator: cachedSim });
    const cachedServer = http.createServer(cachedApp);
    const cachedHub = attachWebSocketServer({
      server: cachedServer,
      simulator: cachedSim,
      pingIntervalMs: 60_000,
      logger: { error: vi.fn() },
    });
    await new Promise((r) => cachedServer.listen(0, "127.0.0.1", r));
    const port = cachedServer.address().port;

    try {
      for (let i = 1; i <= 5; i += 1) {
        await cachedSim.simulateNextBall({ batterRuns: 1 });
      }

      // 1. Reconnect with since=3 -> served 100% from cache, 0 Ball.find queries.
      const findSpy = vi.spyOn(Ball, "find");
      const cacheWs = trackSocket(
        new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=3`)
      );
      const cacheCollector = createMessageCollector(cacheWs);
      await waitForOpen(cacheWs);
      const cachedMsgs = await cacheCollector.waitForCount(2);
      expect(cachedMsgs.map((b) => b.seq)).toEqual([4, 5]);
      expect(findSpy).not.toHaveBeenCalled();
      findSpy.mockRestore();

      // 2. Connect with since=0 (older than cache [3,4,5]) while ball 6 arrives mid-DB-fallback.
      const origGetBallsSince = cachedSim.getBallsSince.bind(cachedSim);
      let releaseDb;
      const dbGate = new Promise((r) => {
        releaseDb = r;
      });
      let dbStartedResolve;
      const dbStarted = new Promise((r) => {
        dbStartedResolve = r;
      });

      const dbSpy = vi
        .spyOn(cachedSim, "getBallsSince")
        .mockImplementationOnce(async (id, since) => {
          const rows = await origGetBallsSince(id, since);
          dbStartedResolve();
          await dbGate;
          return rows;
        });

      const fallbackWs = trackSocket(
        new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`)
      );
      const fallbackCollector = createMessageCollector(fallbackWs);
      await waitForOpen(fallbackWs);
      await dbStarted;

      await cachedSim.simulateNextBall({ batterRuns: 6 });
      releaseDb();

      const all = await fallbackCollector.waitForCount(6, 4000);
      await new Promise((r) => setTimeout(r, 100));
      expect(all.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(fallbackCollector.messages.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6]);
      dbSpy.mockRestore();
    } finally {
      await cachedSim.stop();
      await cachedHub.close();
      await new Promise((r) => cachedServer.close(r));
    }
  });

  it("closes with clear error codes and reasons for invalid inputs and unknown match", async () => {
    const cases = [
      { query: "", code: WS_CLOSE_BAD_REQUEST },
      { query: "?matchId=unknown", code: WS_CLOSE_NOT_FOUND },
      { query: "?matchId=demo&since=-1", code: WS_CLOSE_BAD_REQUEST },
      { query: "?matchId=demo&since=abc", code: WS_CLOSE_BAD_REQUEST },
      { query: "?matchId=demo&since=1.5", code: WS_CLOSE_BAD_REQUEST },
      { query: "?matchId=demo&since=", code: WS_CLOSE_BAD_REQUEST },
      { query: "?matchId=demo&since=1&since=2", code: WS_CLOSE_BAD_REQUEST },
    ];

    for (const testCase of cases) {
      const ws = connectWs(testCase.query);
      const closed = await waitForClose(ws);
      expect(closed.code).toBe(testCase.code);
      expect(closed.reason.length).toBeGreaterThan(0);
    }
  });

  it("removes disconnected clients, terminates unresponsive clients on ping, and isolates bad clients", async () => {
    await wsHub.close();
    wsHub = attachWebSocketServer({
      server,
      simulator,
      pingIntervalMs: 80,
      maxBufferedBytes: 64 * 1024,
      logger: { error: vi.fn() },
    });

    // 1. Disconnected client is removed.
    const temp = connectWs("?matchId=demo");
    await waitForOpen(temp);
    await waitUntil(() => wsHub.getClientCount() === 1);
    temp.close();
    await waitForClose(temp);
    await waitUntil(() => wsHub.getClientCount() === 0);

    // 2. Dead client (autoPong disabled) is terminated by ping heartbeat.
    const deadWs = trackSocket(new WebSocket(`${baseWsUrl}/ws?matchId=demo`, { autoPong: false }));
    const deadClosed = waitForClose(deadWs);
    await waitForOpen(deadWs);
    await waitUntil(() => wsHub.getClientCount() === 1);

    // 3. Healthy client receives live balls even when another socket throws on send.
    const healthyWs = connectWs("?matchId=demo");
    const healthyCollector = createMessageCollector(healthyWs);
    await waitForOpen(healthyWs);

    // Wait for dead client heartbeat timeout.
    await deadClosed;
    await waitUntil(() => wsHub.getClientCount() === 1);

    // Simulate a failing client inside wss.clients by attaching a bad send on a real socket.
    const badWs = connectWs("?matchId=demo");
    await waitForOpen(badWs);
    await waitUntil(() => wsHub.getClientCount() === 2);

    const serverSideSockets = Array.from(wsHub.wss.clients);
    const victim = serverSideSockets.at(-1);
    vi.spyOn(victim, "send").mockImplementation(() => {
      throw new Error("Socket write boom");
    });

    await simulator.simulateNextBall({ batterRuns: 4 });
    const received = await healthyCollector.waitForCount(1);
    expect(received[0].seq).toBe(1);
    await waitUntil(() => wsHub.getClientCount() === 1);
  });
});
