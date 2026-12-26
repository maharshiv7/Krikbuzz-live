import http from "node:http";
import request from "supertest";
import WebSocket from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskService } from "../src/ai/askService.js";
import { CommentaryService } from "../src/ai/commentaryService.js";
import { createApp } from "../src/app.js";
import { ChatService } from "../src/chat/chatService.js";
import { moderateChatMessage } from "../src/chat/moderation.js";
import { seedAdmin } from "../src/config/seedAdmin.js";
import { PredictionService } from "../src/predictions/predictionService.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID } from "../src/simulator/teams.js";
import { attachWebSocketServer } from "../src/ws/wsServer.js";
import { clearTestBalls, clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "contract-test-jwt-secret";
const ADMIN_EMAIL = "contract_admin@example.com";
const ADMIN_PASSWORD = "AdminContract!123";

let simulator;
let predictionService;
let chatService;
let commentaryService;
let askService;
let app;
let server;
let wsHub;
let baseWsUrl;
const openSockets = [];

function connectWs(path) {
  const ws = new WebSocket(`${baseWsUrl}${path}`);
  openSockets.push(ws);
  return ws;
}

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await seedAdmin({ adminEmail: ADMIN_EMAIL, adminPassword: ADMIN_PASSWORD });

  simulator = new MatchSimulator({
    matchId: DEMO_MATCH_ID,
    useLock: false,
    rng: () => 0.5,
  });
  await simulator.init();

  predictionService = new PredictionService({
    simulator,
    logger: { error: vi.fn() },
  });
  predictionService.attach();

  chatService = new ChatService({
    simulator,
    rateLimitMax: 5,
    rateLimitWindowMs: 10_000,
    moderateFn: async (text) =>
      moderateChatMessage(text, {
        llmModerate: async (msg) =>
          /\b(idiot|loser|abuse)\b/i.test(msg)
            ? { allowed: false, reason: "Abusive chat blocked by mocked LLM" }
            : { allowed: true, reason: "ok" },
        logger: { warn: vi.fn() },
      }),
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  });

  commentaryService = new CommentaryService({
    simulator,
    hasWatchers: () => false,
    customLlm: async (ball) => ({
      line: `${ball.striker} scores ${ball.batterRuns} off ${ball.bowler}.`,
    }),
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  commentaryService.attach();

  askService = new AskService({
    simulator,
    rateLimitMax: 5,
    rateLimitWindowMs: 60_000,
    customClassify: async (question) => {
      if (/top scorer/i.test(question)) {
        return { intent: "top_scorer", player: null, innings: null };
      }
      if (/score/i.test(question)) {
        return { intent: "score", player: null, innings: null };
      }
      return { intent: "refuse", player: null, innings: null };
    },
    logger: { warn: vi.fn(), error: vi.fn() },
  });

  app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    simulator,
    predictionService,
    chatService,
    askService,
  });

  server = http.createServer(app);
  wsHub = attachWebSocketServer({
    server,
    simulator,
    predictionService,
    chatService,
    commentaryService,
    pingIntervalMs: 60_000,
    logger: { error: vi.fn() },
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseWsUrl = `ws://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  while (openSockets.length > 0) {
    const ws = openSockets.pop();
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate();
    }
  }
  predictionService.detach();
  commentaryService.detach();
  await Promise.all([predictionService.flush(), commentaryService.flush()]);
  await simulator.stop();
  await wsHub.close();
  await new Promise((resolve) => server.close(resolve));
});

afterAll(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await disconnectTestDb();
});

describe("Required API & WebSocket contract", () => {
  it("verifies every required HTTP route, status code (200/201/400/401/403/404/409/422/429), and /ws feed", async () => {
    // 1. GET /api/health
    const health = await request(app).get("/api/health");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: "ok" });

    // 2. POST /api/auth/signup -> 400, 201, 409
    const badSignup = await request(app)
      .post("/api/auth/signup")
      .send({ email: "not-an-email", password: "123", name: "" });
    expect(badSignup.status).toBe(400);
    expect(badSignup.body.error).toEqual(expect.any(String));

    const signup = await request(app)
      .post("/api/auth/signup")
      .send({ email: "FanContract@Example.com", password: "FanPassword!123", name: "Contract Fan" });
    expect(signup.status).toBe(201);
    expect(signup.body).toEqual({
      token: expect.any(String),
      user: {
        id: expect.any(String),
        name: "Contract Fan",
        email: "fancontract@example.com",
        role: "fan",
        createdAt: expect.any(String),
      },
    });
    expect(signup.body.user.passwordHash).toBeUndefined();

    const dupSignup = await request(app)
      .post("/api/auth/signup")
      .send({ email: "fancontract@example.com", password: "FanPassword!123", name: "Dup" });
    expect(dupSignup.status).toBe(409);

    // 3. POST /api/auth/login -> 400, 401, 200
    const badLogin = await request(app).post("/api/auth/login").send({ email: "bad", password: "" });
    expect(badLogin.status).toBe(400);

    const wrongLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "fancontract@example.com", password: "WrongPassword!" });
    expect(wrongLogin.status).toBe(401);

    const fanLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "fancontract@example.com", password: "FanPassword!123" });
    expect(fanLogin.status).toBe(200);
    expect(fanLogin.body.token).toEqual(expect.any(String));
    expect(fanLogin.body.user.role).toBe("fan");
    const fanToken = fanLogin.body.token;

    const adminLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe("admin");
    const adminToken = adminLogin.body.token;

    // 4. POST /api/matches/:id/simulate -> 401, 403, 200
    const simNoAuth = await request(app).post("/api/matches/demo/simulate").send({});
    expect(simNoAuth.status).toBe(401);

    const simFan = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({});
    expect(simFan.status).toBe(403);

    const simAdmin1 = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(simAdmin1.status).toBe(200);
    expect(simAdmin1.body.ball).toMatchObject({
      type: "ball",
      matchId: "demo",
      seq: 1,
      matchNumber: 1,
      innings: 1,
    });
    expect(simAdmin1.body.match.scorecard).toMatchObject({
      runs: expect.any(Number),
      wickets: expect.any(Number),
      legalBalls: expect.any(Number),
      overs: expect.any(String),
      runRate: expect.any(Number),
    });

    // 5. GET /api/matches & GET /api/matches/:id/balls?since=<seq>
    const matchesRes = await request(app).get("/api/matches");
    expect(matchesRes.status).toBe(200);
    expect(Array.isArray(matchesRes.body.matches)).toBe(true);
    expect(matchesRes.body.matches[0]).toMatchObject({
      id: "demo",
      status: "live",
      lastSeq: 1,
      scorecard: expect.objectContaining({ overs: expect.any(String) }),
    });

    const badSince = await request(app).get("/api/matches/demo/balls?since=abc");
    expect(badSince.status).toBe(400);

    const unknownBalls = await request(app).get("/api/matches/missing/balls?since=0");
    expect(unknownBalls.status).toBe(404);

    const ballsRes = await request(app).get("/api/matches/demo/balls?since=0");
    expect(ballsRes.status).toBe(200);
    expect(ballsRes.body.balls).toHaveLength(1);
    expect(ballsRes.body.balls[0].seq).toBe(1);

    // 6. WS /ws?matchId=demo&since=0 -> replays seq 1, then streams seq 2 live; bad inputs close cleanly.
    const badWs = connectWs("/ws?matchId=unknown&since=0");
    const badWsClose = await new Promise((resolve) =>
      badWs.on("close", (code, reason) => resolve({ code, reason: reason.toString() }))
    );
    expect(badWsClose.code).toBe(4404);

    const badSinceWs = connectWs("/ws?matchId=demo&since=abc");
    const badSinceWsClose = await new Promise((resolve) =>
      badSinceWs.on("close", (code, reason) => resolve({ code, reason: reason.toString() }))
    );
    expect(badSinceWsClose.code).toBe(4400);

    const ws = connectWs("/ws?matchId=demo&since=0");
    const wsBalls = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.type === "ball") wsBalls.push(msg);
    });
    await new Promise((resolve) => ws.once("open", resolve));
    await new Promise((resolve) => setTimeout(resolve, 100));

    const simAdmin2 = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(simAdmin2.status).toBe(200);
    expect(simAdmin2.body.ball.seq).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(wsBalls.map((b) => b.seq)).toEqual([1, 2]);
    expect(wsBalls.every((b) => b.type === "ball" && Number.isInteger(b.seq))).toBe(true);

    // 7. POST /api/matches/:id/predictions -> 401, 400, 201, 409 (duplicate & locked)
    const predNoAuth = await request(app)
      .post("/api/matches/demo/predictions")
      .send({ innings: 1, over: 2, bucket: "6-10" });
    expect(predNoAuth.status).toBe(401);

    const predBad = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ innings: 1, over: 2, bucket: "invalid" });
    expect(predBad.status).toBe(400);

    const predLocked = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(predLocked.status).toBe(409);

    const predOk = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ innings: 1, over: 2, bucket: "6-10" });
    expect(predOk.status).toBe(201);
    expect(predOk.body.prediction).toMatchObject({
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
      over: 2,
      bucket: "6-10",
      status: "pending",
      points: 0,
    });

    const predDup = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ innings: 1, over: 2, bucket: "0-5" });
    expect(predDup.status).toBe(409);

    // 8. GET /api/matches/:id/leaderboard -> 404, 200 (no email/password)
    const lbMissing = await request(app).get("/api/matches/unknown/leaderboard");
    expect(lbMissing.status).toBe(404);

    const lbRes = await request(app).get("/api/matches/demo/leaderboard");
    expect(lbRes.status).toBe(200);
    expect(Array.isArray(lbRes.body.leaderboard)).toBe(true);
    expect(JSON.stringify(lbRes.body)).not.toMatch(/email|passwordHash/i);

    // 9. POST /api/matches/:id/chat -> 401, 400, 422, 201, 429
    const chatNoAuth = await request(app).post("/api/matches/demo/chat").send({ text: "Hi" });
    expect(chatNoAuth.status).toBe(401);

    const chatBad = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "" });
    expect(chatBad.status).toBe(400);

    const chatAbuse = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "you are a total loser" });
    expect(chatAbuse.status).toBe(422);
    expect(chatAbuse.body.error).toEqual(expect.any(String));

    // Note: chatAbuse consumed slot 1 of the 5-per-10s limit, so 4 clean messages succeed (201) before slot 6 returns 429.
    for (let i = 0; i < 4; i += 1) {
      const chatOk = await request(app)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${fanToken}`)
        .send({ text: `Great shot #${i + 1}!` });
      expect(chatOk.status).toBe(201);
      expect(chatOk.body.message).toMatchObject({
        type: "chat",
        matchId: "demo",
        name: "Contract Fan",
        text: `Great shot #${i + 1}!`,
      });
      expect(chatOk.body.message.seq).toBeUndefined();
    }

    const chatLimited = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "6th message in 10s" });
    expect(chatLimited.status).toBe(429);

    // 10. POST /api/matches/:id/ask -> 400, 200 (grounded & refusal), 429
    const askBad = await request(app).post("/api/matches/demo/ask").send({ question: "  " });
    expect(askBad.status).toBe(400);

    const askTop = await request(app)
      .post("/api/matches/demo/ask")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ question: "Who is the top scorer?" });
    expect(askTop.status).toBe(200);
    expect(askTop.body).toEqual({ answer: expect.stringContaining("Match #1, Innings 1") });

    const askRefuse = await request(app)
      .post("/api/matches/demo/ask")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ question: "Who will win?" });
    expect(askRefuse.status).toBe(200);
    expect(askRefuse.body.answer).toMatch(/cannot make predictions/i);

    // Hit Ask user+IP rate limit (max 5 in test instance -> 3 more pass, 6th returns 429).
    for (let i = 0; i < 3; i += 1) {
      const ok = await request(app)
        .post("/api/matches/demo/ask")
        .set("Authorization", `Bearer ${fanToken}`)
        .send({ question: "What is the score?" });
      expect(ok.status).toBe(200);
    }
    const askLimited = await request(app)
      .post("/api/matches/demo/ask")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ question: "What is the score?" });
    expect(askLimited.status).toBe(429);
  });
});
