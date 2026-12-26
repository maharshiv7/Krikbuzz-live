import http from "node:http";
import request from "supertest";
import WebSocket from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { ChatService } from "../src/chat/chatService.js";
import { moderateChatMessage } from "../src/chat/moderation.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID } from "../src/simulator/teams.js";
import { attachWebSocketServer } from "../src/ws/wsServer.js";
import { clearTestBalls, clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-chat-m5";

let simulator;
let chatService;
let moderateMock;
let app;
let server;
let wsHub;
let baseWsUrl;
let fan1Token;
let fan2Token;
const openSockets = [];

async function createFan(name, email) {
  const res = await request(app).post("/api/auth/signup").send({
    name,
    email,
    password: "FanPassword!123",
  });
  return { token: res.body.token, user: res.body.user };
}

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);

  simulator = new MatchSimulator({
    matchId: DEMO_MATCH_ID,
    useLock: false,
    rng: () => 0.5,
  });
  await simulator.init();

  moderateMock = vi.fn(async (text) =>
    moderateChatMessage(text, {
      llmModerate: async () => ({ allowed: true, reason: "ok" }),
      logger: { warn: vi.fn() },
    })
  );

  chatService = new ChatService({
    simulator,
    moderateFn: moderateMock,
    logger: { warn: vi.fn(), error: vi.fn() },
  });

  app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    simulator,
    chatService,
  });
  server = http.createServer(app);
  wsHub = attachWebSocketServer({
    server,
    simulator,
    chatService,
    pingIntervalMs: 60_000,
    logger: { error: vi.fn() },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  baseWsUrl = `ws://127.0.0.1:${server.address().port}`;

  fan1Token = (await createFan("Virat Fan", "chat1@example.com")).token;
  fan2Token = (await createFan("Rohit Fan", "chat2@example.com")).token;
});

afterEach(async () => {
  while (openSockets.length > 0) {
    const ws = openSockets.pop();
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate();
    }
  }
  await simulator.stop();
  await wsHub.close();
  await new Promise((r) => server.close(r));
});

afterAll(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await disconnectTestDb();
});

describe("Fan chat API & WebSocket", () => {
  it("enforces auth (401), unknown match (404), and text validation (400)", async () => {
    const unauth = await request(app)
      .post("/api/matches/demo/chat")
      .send({ text: "Hello" });
    expect(unauth.status).toBe(401);

    const unknown = await request(app)
      .post("/api/matches/unknown/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "Hello" });
    expect(unknown.status).toBe(404);

    const empty = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "   " });
    expect(empty.status).toBe(400);

    const tooLong = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "x".repeat(301) });
    expect(tooLong.status).toBe(400);
  });

  it("trims text, hides email, saves to DB, broadcasts type='chat' with no seq, and replays on reconnect without duplicates", async () => {
    const ws1 = new WebSocket(`${baseWsUrl}/ws?matchId=demo&since=0`);
    openSockets.push(ws1);
    const msgs1 = [];
    ws1.on("message", (raw) => msgs1.push(JSON.parse(raw.toString("utf8"))));
    await new Promise((r) => ws1.once("open", r));

    const postRes = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "  he killed that bowler!  " });

    expect(postRes.status).toBe(201);
    expect(postRes.body.message).toMatchObject({
      type: "chat",
      matchId: "demo",
      name: "Virat Fan",
      text: "he killed that bowler!",
    });
    expect(postRes.body.message.seq).toBeUndefined();
    expect(JSON.stringify(postRes.body)).not.toMatch(/email|chat1@example\.com/i);

    await new Promise((r) => setTimeout(r, 150));
    const liveChat = msgs1.find((m) => m.type === "chat");
    expect(liveChat).toBeDefined();
    expect(liveChat.seq).toBeUndefined();
    expect(liveChat.text).toBe("he killed that bowler!");

    // Reconnecting client receives recent chat messages via WS without auth.
    const ws2 = new WebSocket(`${baseWsUrl}/ws?matchId=demo&since=0`);
    openSockets.push(ws2);
    const msgs2 = [];
    ws2.on("message", (raw) => msgs2.push(JSON.parse(raw.toString("utf8"))));
    await new Promise((r) => ws2.once("open", r));
    await new Promise((r) => setTimeout(r, 200));

    const replayedChats = msgs2.filter((m) => m.type === "chat");
    expect(replayedChats).toHaveLength(1);
    expect(replayedChats[0].id).toBe(postRes.body.message.id);

    // GET /api/matches/:id/chat also returns recent messages without emails.
    const getRes = await request(app).get("/api/matches/demo/chat");
    expect(getRes.status).toBe(200);
    expect(getRes.body.messages).toHaveLength(1);
  });

  it("enforces 5 messages per 10s rate limit including simultaneous bursts (429)", async () => {
    const burst = await Promise.all(
      Array.from({ length: 7 }, (_, idx) =>
        request(app)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${fan1Token}`)
          .send({ text: `Cheer #${idx + 1}` })
      )
    );

    const statuses = burst.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);

    // A second fan is not affected by fan1's rate limit.
    const fan2Res = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ text: "Go Blaze!" });
    expect(fan2Res.status).toBe(201);
  });

  it("blocks abuse with HTTP 422 via word list and mocked LLM, and allows clean text on LLM failure", async () => {
    // 1. Word list catches Hindi/Gujarati/English abuse -> 422.
    const wlRes = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "tu bhenchod hai" });
    expect(wlRes.status).toBe(422);

    // 2. Mocked LLM catches subtle abuse -> 422.
    moderateMock.mockResolvedValueOnce({
      allowed: false,
      source: "llm",
      reason: "Targeted harassment",
    });
    const llmBlock = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "You are a worthless loser" });
    expect(llmBlock.status).toBe(422);

    // 3. LLM failure fallback allows word-list-clean message and logs warning.
    const warnSpy = vi.fn();
    moderateMock.mockImplementationOnce((text) =>
      moderateChatMessage(text, {
        llmModerate: async () => {
          throw new Error("Upstream LLM timeout");
        },
        logger: { warn: warnSpy },
      })
    );
    const fallbackRes = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "What a tense chase!" });
    expect(fallbackRes.status).toBe(201);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("moderation delay never delays the ball feed", async () => {
    moderateMock.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 900));
      return { allowed: true, source: "llm", reason: null };
    });

    const chatPromise = request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "Slow moderation test" });

    const ballStart = Date.now();
    const ballRes = await simulator.simulateNextBall({ batterRuns: 4 });
    const ballMs = Date.now() - ballStart;

    expect(ballRes.ball.seq).toBe(1);
    expect(ballMs).toBeLessThan(700);
    expect((await chatPromise).status).toBe(201);
  });

  it("measures stage timings and only broadcasts to other clients after moderation passes", async () => {
    const infoLogs = [];
    const timings = [];
    const timedService = new ChatService({
      simulator,
      logger: { info: (msg) => infoLogs.push(msg), warn: vi.fn(), error: vi.fn() },
      onTiming: (t) => timings.push(t),
      moderateFn: async (text) =>
        moderateChatMessage(text, {
          llmModerate: async () => {
            await new Promise((r) => setTimeout(r, 80));
            return text.includes("insult")
              ? { allowed: false, reason: "Abuse" }
              : { allowed: true, reason: "ok" };
          },
          logger: { warn: vi.fn() },
        }),
    });

    const app2 = createApp({
      jwtSecret: TEST_JWT_SECRET,
      simulator,
      chatService: timedService,
    });
    const srv2 = http.createServer(app2);
    const hub2 = attachWebSocketServer({
      server: srv2,
      simulator,
      chatService: timedService,
      pingIntervalMs: 60_000,
      logger: { error: vi.fn() },
    });
    await new Promise((r) => srv2.listen(0, "127.0.0.1", r));

    const watcher = new WebSocket(`ws://127.0.0.1:${srv2.address().port}/ws?matchId=demo&since=0`);
    openSockets.push(watcher);
    const seenByWatcher = [];
    watcher.on("message", (raw) => seenByWatcher.push(JSON.parse(raw.toString("utf8"))));
    await new Promise((r) => watcher.once("open", r));

    try {
      const blockedRes = await request(app2)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${fan1Token}`)
        .send({ text: "You are an insult" });
      expect(blockedRes.status).toBe(422);
      await new Promise((r) => setTimeout(r, 100));
      expect(seenByWatcher.filter((m) => m.type === "chat")).toHaveLength(0);

      const okRes = await request(app2)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${fan1Token}`)
        .send({ text: "What a yorker!" });
      expect(okRes.status).toBe(201);
      await new Promise((r) => setTimeout(r, 100));
      expect(seenByWatcher.filter((m) => m.type === "chat")).toHaveLength(1);

      expect(timings).toHaveLength(2);
      expect(timings[1]).toMatchObject({
        status: "ok",
        rateLimitMs: expect.any(Number),
        wordListMs: expect.any(Number),
        llmMs: expect.any(Number),
        dbSaveMs: expect.any(Number),
        broadcastMs: expect.any(Number),
        totalMs: expect.any(Number),
      });
      expect(infoLogs.some((line) => line.includes("[chat] match=demo status=ok"))).toBe(true);
    } finally {
      await hub2.close();
      await new Promise((r) => srv2.close(r));
    }
  });

  it("isolates chat rate limits per user and allows posting again once the window expires", async () => {
    const shortChatService = new ChatService({
      simulator,
      rateLimitMax: 2,
      rateLimitWindowMs: 2500,
      moderateFn: moderateMock,
      logger: { warn: vi.fn(), error: vi.fn() },
    });
    const shortApp = createApp({
      jwtSecret: TEST_JWT_SECRET,
      simulator,
      chatService: shortChatService,
    });

    for (let i = 0; i < 2; i += 1) {
      const ok = await request(shortApp)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${fan1Token}`)
        .send({ text: `Msg ${i + 1}` });
      expect(ok.status).toBe(201);
    }

    const fan1Blocked = await request(shortApp)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "Msg 3" });
    expect(fan1Blocked.status).toBe(429);

    // Fan 2 has an independent limit and is not blocked.
    const fan2Ok = await request(shortApp)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ text: "Fan 2 clean msg" });
    expect(fan2Ok.status).toBe(201);

    // After the 2500ms window expires, Fan 1 can post again.
    await new Promise((r) => setTimeout(r, 2600));
    const fan1Recovered = await request(shortApp)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ text: "Back after window" });
    expect(fan1Recovered.status).toBe(201);
  });
});
