import { EventEmitter } from "node:events";
import http from "node:http";
import request from "supertest";
import WebSocket from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskService } from "../src/ai/askService.js";
import { CommentaryService } from "../src/ai/commentaryService.js";
import { InningsSummaryService } from "../src/ai/inningsSummaryService.js";
import { createApp } from "../src/app.js";
import { ChatService } from "../src/chat/chatService.js";
import { moderateChatMessage } from "../src/chat/moderation.js";
import { validateEnv } from "../src/config/env.js";
import { PredictionService } from "../src/predictions/predictionService.js";
import { RedisBus } from "../src/realtime/redisBus.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID } from "../src/simulator/teams.js";
import { attachWebSocketServer } from "../src/ws/wsServer.js";
import { clearTestBalls, clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-redis-g1";

class InMemoryRedisBroker {
  constructor() {
    this.subscribers = new Map();
    this.down = false;
    this.dropFilter = null;
    this.clients = new Set();
  }

  createFactory() {
    const broker = this;
    return () => {
      const client = new EventEmitter();
      client.status = "wait";
      broker.clients.add(client);

      client.connect = async () => {
        if (broker.down) {
          client.status = "reconnecting";
          const err = new Error("Redis connection refused");
          client.emit("error", err);
          throw err;
        }
        client.status = "ready";
        client.emit("ready");
      };

      client.subscribe = async (channel) => {
        if (broker.down) throw new Error("Redis down");
        if (!broker.subscribers.has(channel)) {
          broker.subscribers.set(channel, new Set());
        }
        broker.subscribers.get(channel).add(client);
      };

      client.publish = async (channel, raw) => {
        if (broker.down) {
          throw new Error("Redis down");
        }
        const parsed = JSON.parse(raw);
        if (broker.dropFilter && broker.dropFilter(parsed)) {
          return 0;
        }
        const subs = broker.subscribers.get(channel) || new Set();
        for (const sub of subs) {
          queueMicrotask(() => sub.emit("message", channel, raw));
        }
        return subs.size;
      };

      client.quit = async () => {
        client.status = "end";
        for (const subs of broker.subscribers.values()) {
          subs.delete(client);
        }
      };
      client.disconnect = () => {
        client.status = "end";
      };

      return client;
    };
  }

  async simulateOutage() {
    this.down = true;
    for (const c of this.clients) {
      c.status = "reconnecting";
      c.emit("error", new Error("Redis outage"));
      c.emit("close");
    }
  }

  async simulateRecovery() {
    this.down = false;
    for (const c of this.clients) {
      c.status = "ready";
      c.emit("ready");
    }
  }
}

async function createClusterInstance({
  broker,
  ownerId,
  customCommentaryLlm,
  customSummaryLlm,
  standbyPollMs = 5000,
}) {
  const redisBus = new RedisBus({
    clientFactory: broker ? broker.createFactory() : null,
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  });
  await redisBus.connect();

  const simulator = new MatchSimulator({
    matchId: DEMO_MATCH_ID,
    ownerId,
    useLock: true,
    leaseMs: 1500,
    standbyPollMs,
    redisBus,
    rng: () => 0.5,
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  });
  await simulator.init();

  const predictionService = new PredictionService({
    simulator,
    logger: { error: vi.fn() },
  });
  predictionService.attach();

  const chatService = new ChatService({
    simulator,
    rateLimitMax: 5,
    rateLimitWindowMs: 10_000,
    moderateFn: async (text) =>
      moderateChatMessage(text, {
        llmModerate: async () => ({ allowed: true, reason: "ok" }),
        logger: { warn: vi.fn() },
      }),
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  });

  const askService = new AskService({
    simulator,
    rateLimitMax: 4,
    rateLimitWindowMs: 60_000,
    customClassify: async () => ({ intent: "score", player: null, innings: null }),
    logger: { warn: vi.fn(), error: vi.fn() },
  });

  let wsHub = null;
  const commentaryService = new CommentaryService({
    simulator,
    hasWatchers: (matchId) =>
      Boolean(wsHub && wsHub.getClientCount(matchId, { includeRemote: true }) > 0),
    customLlm: customCommentaryLlm,
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  commentaryService.attach();

  const summaryService = new InningsSummaryService({
    simulator,
    customLlm: customSummaryLlm,
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  summaryService.attach();

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    simulator,
    predictionService,
    chatService,
    askService,
    summaryService,
  });
  const server = http.createServer(app);
  wsHub = attachWebSocketServer({
    server,
    simulator,
    predictionService,
    chatService,
    commentaryService,
    summaryService,
    redisBus,
    pingIntervalMs: 60_000,
    logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  return {
    redisBus,
    simulator,
    predictionService,
    chatService,
    askService,
    commentaryService,
    summaryService,
    app,
    server,
    wsHub,
    baseHttp: `http://127.0.0.1:${port}`,
    baseWs: `ws://127.0.0.1:${port}`,
    async close() {
      commentaryService.detach();
      await commentaryService.flush();
      summaryService.detach();
      await summaryService.flush();
      predictionService.detach();
      await predictionService.flush();
      await simulator.stop();
      await wsHub.close();
      await redisBus.close();
      await new Promise((r) => server.close(r));
    },
  };
}

const openSockets = [];
function connectWs(baseWs, since = 0) {
  const ws = new WebSocket(`${baseWs}/ws?matchId=demo&since=${since}`);
  openSockets.push(ws);
  return ws;
}

async function waitFor(predicate, timeoutMs = 4000, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
});

afterEach(() => {
  while (openSockets.length > 0) {
    const ws = openSockets.pop();
    if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
  }
});

afterAll(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await disconnectTestDb();
});

describe("G1 Redis pub/sub multi-instance scaling", () => {
  it("keeps REDIS_URL optional so single-instance env and RedisBus work without Redis", async () => {
    const parsed = validateEnv({
      MONGODB_URI: "mongodb+srv://user:pass@cluster.mongodb.net/app",
      JWT_SECRET: "secret-key",
      ADMIN_EMAIL: "admin@example.com",
      ADMIN_PASSWORD: "AdminPassword!123",
    });
    expect(parsed.REDIS_URL).toBeUndefined();

    const bus = new RedisBus();
    expect(bus.enabled).toBe(false);
    expect(bus.isConnected()).toBe(false);
    expect(await bus.connect()).toEqual({ enabled: false, connected: false });
    expect(await bus.publish("ball", { seq: 1 })).toBe(false);
    await bus.close();
  });

  it("delivers balls, commentary, summaries, chat, and leaderboard once across 2 instances and enforces cross-instance Chat/Ask rate limits", async () => {
    const broker = new InMemoryRedisBroker();
    const instA = await createClusterInstance({
      broker,
      ownerId: "owner-a",
      customCommentaryLlm: async (b) => ({
        line: `AI: ${b.striker} hits ${b.bowler} for ${b.batterRuns} runs.`,
      }),
      customSummaryLlm: async (f) => ({
        highlights: [
          `${f.topBatter.name} scored ${f.topBatter.runs} off ${f.topBatter.balls} balls.`,
          `${f.bestBowler.name} took ${f.bestBowler.wickets}/${f.bestBowler.runs} in ${f.bestBowler.overs} overs.`,
          `Over ${f.biggestOver.over} produced ${f.biggestOver.runs} runs (${f.fours} fours, ${f.sixes} sixes).`,
        ],
      }),
    });
    const instB = await createClusterInstance({
      broker,
      ownerId: "owner-b",
    });

    try {
      // Only instance A acquires the lease.
      expect(await instA.simulator.acquireOrRenewLease()).toBe(true);
      expect(await instB.simulator.acquireOrRenewLease()).toBe(false);

      // Connect WS client to A and WS client to standby B (and B only has watchers, verifying remote watcher presence!).
      const wsB = connectWs(instB.baseWs, 0);
      const msgsB = [];
      wsB.on("message", (raw) => msgsB.push(JSON.parse(raw.toString("utf8"))));
      await new Promise((r) => wsB.once("open", r));
      await new Promise((r) => setTimeout(r, 80));

      const wsA = connectWs(instA.baseWs, 0);
      const msgsA = [];
      wsA.on("message", (raw) => msgsA.push(JSON.parse(raw.toString("utf8"))));
      await new Promise((r) => wsA.once("open", r));
      await new Promise((r) => setTimeout(r, 80));

      // Sign up a fan on A and place prediction for Over 1.
      const signup = await request(instA.app).post("/api/auth/signup").send({
        name: "Cluster Fan",
        email: "cluster@example.com",
        password: "Password!123",
      });
      const fanToken = signup.body.token;
      await request(instA.app)
        .post("/api/matches/demo/predictions")
        .set("Authorization", `Bearer ${fanToken}`)
        .send({ innings: 1, over: 1, bucket: "6-10" });

      // Post chat on A -> must appear on B once; also test 5/10s rate limit across A and B!
      for (let i = 0; i < 3; i += 1) {
        const resA = await request(instA.app)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${fanToken}`)
          .send({ text: `Cheer A-${i}` });
        expect(resA.status).toBe(201);
      }
      for (let i = 0; i < 2; i += 1) {
        const resB = await request(instB.app)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${fanToken}`)
          .send({ text: `Cheer B-${i}` });
        expect(resB.status).toBe(201);
      }
      const rateBlockedB = await request(instB.app)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${fanToken}`)
        .send({ text: "Over limit across instances" });
      expect(rateBlockedB.status).toBe(429);

      // Ask rate limit (max 4) also holds across A + B.
      for (let i = 0; i < 2; i += 1) {
        expect(
          (
            await request(instA.app)
              .post("/api/matches/demo/ask")
              .set("Authorization", `Bearer ${fanToken}`)
              .send({ question: "Score?" })
          ).status
        ).toBe(200);
        expect(
          (
            await request(instB.app)
              .post("/api/matches/demo/ask")
              .set("Authorization", `Bearer ${fanToken}`)
              .send({ question: "Score?" })
          ).status
        ).toBe(200);
      }
      expect(
        (
          await request(instA.app)
            .post("/api/matches/demo/ask")
            .set("Authorization", `Bearer ${fanToken}`)
            .send({ question: "Score?" })
        ).status
      ).toBe(429);

      // Bowl Over 1 (total 6 runs -> exact hit!) + 1 wicket, then 9 more wickets to end Innings 1 (all_out)!
      await instA.simulator.simulateNextBall({ batterRuns: 6 });
      for (let i = 0; i < 5; i += 1) {
        await instA.simulator.simulateNextBall({ batterRuns: 0 });
      }
      await instA.predictionService.flush();
      for (let w = 0; w < 10; w += 1) {
        await instA.simulator.simulateNextBall({ wicket: { kind: "bowled" } });
      }

      await Promise.all([
        instA.commentaryService.flush(),
        instA.summaryService.flush(),
        instA.predictionService.flush(),
      ]);
      await new Promise((r) => setTimeout(r, 150));

      for (const msgs of [msgsA, msgsB]) {
        const balls = msgs.filter((m) => m.type === "ball");
        expect(balls.map((b) => b.seq)).toEqual(
          Array.from({ length: 16 }, (_, idx) => idx + 1)
        );

        const chats = msgs.filter((m) => m.type === "chat");
        expect(chats).toHaveLength(5);

        const commentaries = msgs.filter((m) => m.type === "commentary");
        expect(commentaries.length).toBeGreaterThanOrEqual(1);

        const leaderboards = msgs.filter((m) => m.type === "leaderboard");
        expect(leaderboards.length).toBeGreaterThanOrEqual(1);
        expect(leaderboards.at(-1).leaderboard[0].points).toBe(10);

        const summaries = msgs.filter((m) => m.type === "summary");
        expect(summaries).toHaveLength(1);
        expect(summaries[0].highlights).toHaveLength(3);
      }
    } finally {
      await Promise.all([instA.close(), instB.close()]);
    }
  });

  it("heals dropped pub/sub seq gaps from MongoDB in order, survives Redis outage with DB fallback, and reloads recent chat on Redis reconnect", async () => {
    const broker = new InMemoryRedisBroker();
    const instA = await createClusterInstance({
      broker,
      ownerId: "owner-gap-a",
    });
    const instB = await createClusterInstance({
      broker,
      ownerId: "owner-gap-b",
      standbyPollMs: 120,
    });

    try {
      await instA.simulator.acquireOrRenewLease();
      const wsB = connectWs(instB.baseWs, 0);
      const msgsB = [];
      wsB.on("message", (raw) => msgsB.push(JSON.parse(raw.toString("utf8"))));
      await new Promise((r) => wsB.once("open", r));
      await new Promise((r) => setTimeout(r, 80));

      // Drop seq=2 on pub/sub! When seq=3 arrives, B detects gap (1 -> 3) and fills seq=2,3 from MongoDB in order.
      broker.dropFilter = (ev) => ev.kind === "ball" && ev.payload?.seq === 2;
      await instA.simulator.simulateNextBall({ batterRuns: 1 });
      await instA.simulator.simulateNextBall({ batterRuns: 2 });
      await instA.simulator.simulateNextBall({ batterRuns: 4 });
      await waitFor(() => msgsB.filter((m) => m.type === "ball").length >= 3);

      const ballsAfterGap = msgsB.filter((m) => m.type === "ball").map((b) => b.seq);
      expect(ballsAfterGap).toEqual([1, 2, 3]);
      broker.dropFilter = null;

      // Simulate Redis outage: instances must NOT crash; DB polling delivers seq=4 on standby B.
      instB.simulator.start();
      await broker.simulateOutage();
      expect(instB.redisBus.isConnected()).toBe(false);

      await instA.simulator.simulateNextBall({ batterRuns: 6 });

      // Post a chat message during outage (saved in DB, missed over Redis pub/sub).
      const signup = await request(instA.app).post("/api/auth/signup").send({
        name: "Outage Fan",
        email: "outage@example.com",
        password: "Password!123",
      });
      await request(instA.app)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${signup.body.token}`)
        .send({ text: "Sent during Redis outage!" });

      // Wait for standby DB poll to deliver seq=4 despite Redis being down.
      await waitFor(() => msgsB.filter((m) => m.type === "ball").length >= 4);
      expect(msgsB.filter((m) => m.type === "ball").map((b) => b.seq)).toEqual([1, 2, 3, 4]);
      // Outage chat hasn't arrived yet via pub/sub while Redis was down.
      expect(msgsB.filter((m) => m.type === "chat")).toHaveLength(0);

      // Recover Redis -> standby B reloads recent chat & recovers without duplicates!
      await broker.simulateRecovery();
      await waitFor(() => msgsB.filter((m) => m.type === "chat").length >= 1);

      const chatsAfterRecover = msgsB.filter((m) => m.type === "chat");
      expect(chatsAfterRecover).toHaveLength(1);
      expect(chatsAfterRecover[0].text).toBe("Sent during Redis outage!");

      // Bowl seq=5 after recovery -> arrives once over Redis pub/sub!
      await instA.simulator.simulateNextBall({ batterRuns: 1 });
      await waitFor(() => msgsB.filter((m) => m.type === "ball").length >= 5);
      expect(msgsB.filter((m) => m.type === "ball").map((b) => b.seq)).toEqual([
        1, 2, 3, 4, 5,
      ]);
    } finally {
      await Promise.all([instA.close(), instB.close()]);
    }
  });
});
