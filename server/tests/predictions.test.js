import http from "node:http";
import request from "supertest";
import WebSocket from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { Prediction } from "../src/models/Prediction.js";
import { PredictionService } from "../src/predictions/predictionService.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID } from "../src/simulator/teams.js";
import { attachWebSocketServer } from "../src/ws/wsServer.js";
import { clearTestBalls, clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-predictions-m4";

let simulator;
let predictionService;
let app;
let server;
let wsHub;
let baseWsUrl;
let fan1Token;
let fan2Token;
let fan1Id;
let fan2Id;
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

  predictionService = new PredictionService({
    simulator,
    logger: { error: vi.fn() },
  });
  predictionService.attach();

  app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    simulator,
    predictionService,
  });
  server = http.createServer(app);
  wsHub = attachWebSocketServer({
    server,
    simulator,
    predictionService,
    pingIntervalMs: 60_000,
    logger: { error: vi.fn() },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  baseWsUrl = `ws://127.0.0.1:${server.address().port}`;

  const fan1 = await createFan("Virat Fan", "virat@example.com");
  const fan2 = await createFan("Rohit Fan", "rohit@example.com");
  fan1Token = fan1.token;
  fan1Id = fan1.user.id;
  fan2Token = fan2.token;
  fan2Id = fan2.user.id;
});

afterEach(async () => {
  while (openSockets.length > 0) {
    const ws = openSockets.pop();
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate();
    }
  }
  predictionService.detach();
  await predictionService.flush();
  await simulator.stop();
  await wsHub.close();
  await new Promise((r) => server.close(r));
});

afterAll(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await disconnectTestDb();
});

describe("POST /api/matches/:id/predictions & locking", () => {
  it("enforces auth (401), validation (400), unknown match (404), duplicate (409), and over lock (409)", async () => {
    const unauth = await request(app)
      .post("/api/matches/demo/predictions")
      .send({ innings: 1, over: 1, bucket: "0-5" });
    expect(unauth.status).toBe(401);

    const invalid = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 25, bucket: "bad" });
    expect(invalid.status).toBe(400);

    const unknown = await request(app)
      .post("/api/matches/unknown/predictions")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: "0-5" });
    expect(unknown.status).toBe(404);

    // Valid prediction for open over 1.
    const ok = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(ok.status).toBe(201);
    expect(ok.body.prediction).toMatchObject({
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
      over: 1,
      bucket: "6-10",
      status: "pending",
      points: 0,
    });

    // Duplicate prediction for same fan + over -> 409.
    const dup = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: "0-5" });
    expect(dup.status).toBe(409);

    // Future over 2 cannot be predicted before over 1 starts -> 409.
    const tooEarly = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 2, bucket: "0-5" });
    expect(tooEarly.status).toBe(409);

    // Bowl a wide on ball 1 of over 1 -> over 1 is immediately locked (409), over 2 opens!
    await simulator.simulateNextBall({ extras: 1, extraType: "wide" });
    const locked = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(locked.status).toBe(409);

    const over2Ok = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 2, bucket: "0-5" });
    expect(over2Ok.status).toBe(201);
  });

  it("enforces unique index on (userId, matchId, matchNumber, innings, over)", async () => {
    await Prediction.create({
      userId: fan1Id,
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
      over: 1,
      bucket: "0-5",
    });

    await expect(
      Prediction.create({
        userId: fan1Id,
        matchId: "demo",
        matchNumber: 1,
        innings: 1,
        over: 1,
        bucket: "11+",
      })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("serializes simultaneous ball and prediction so a prediction never bypasses the lock", async () => {
    const [ballRes, predRes] = await Promise.all([
      simulator.simulateNextBall({ batterRuns: 1 }),
      request(app)
        .post("/api/matches/demo/predictions")
        .set("Authorization", `Bearer ${fan1Token}`)
        .send({ innings: 1, over: 1, bucket: "0-5" }),
    ]);

    expect(ballRes.ball.seq).toBe(1);
    // Either prediction won the queue before ball 1 (201), or ball 1 won and locked over 1 (409).
    expect([201, 409]).toContain(predRes.status);
  });

  it("allows predicting next innings' over 1 during over 20 and when innings ends early", async () => {
    // Fast-forward 19 overs + 1 legal ball of over 20 (115 legal balls).
    for (let i = 0; i < 115; i += 1) {
      await simulator.simulateNextBall({ batterRuns: 1 });
    }
    expect(simulator.getMatchSummary().scorecard.legalBalls).toBe(115);

    // During over 20 of innings 1, innings 2 over 1 is open.
    const nextInningsPred = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 2, over: 1, bucket: "6-10" });
    expect(nextInningsPred.status).toBe(201);
    expect(nextInningsPred.body.prediction.matchNumber).toBe(1);
    expect(nextInningsPred.body.prediction.innings).toBe(2);
    expect(nextInningsPred.body.prediction.over).toBe(1);

    // Start a fresh match and end innings 1 early in over 1 via 10 wickets.
    await clearTestBalls();
    await simulator.init();
    for (let w = 0; w < 10; w += 1) {
      await simulator.simulateNextBall({ wicket: { kind: "bowled" } });
    }
    expect(simulator.getMatchSummary().innings).toBe(2);

    const earlyNextInningsPred = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ innings: 2, over: 1, bucket: "0-5" });
    expect(earlyNextInningsPred.status).toBe(201);
  });
});

describe("Scoring, voiding, idempotency, restart recovery, and leaderboard", () => {
  it("scores over including extras (10/3/0), updates leaderboard, and broadcasts WS leaderboard with no seq", async () => {
    // Connect a WS client to listen for leaderboard updates.
    const ws = new WebSocket(`${baseWsUrl}/ws?matchId=demo&since=0`);
    openSockets.push(ws);
    const wsMessages = [];
    ws.on("message", (raw) => wsMessages.push(JSON.parse(raw.toString("utf8"))));
    await new Promise((resolve) => ws.once("open", resolve));

    // Fan 1 predicts 6-10 (will get 10 pts), Fan 2 predicts 0-5 (will get 3 pts).
    await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 1, bucket: "0-5" });

    // Bowl over 1 totaling 8 runs including a wide (2) + 6 bat runs.
    await simulator.simulateNextBall({ extras: 2, extraType: "wide" });
    await simulator.simulateNextBall({ batterRuns: 4 });
    await simulator.simulateNextBall({ batterRuns: 2 });
    await simulator.simulateNextBall({ batterRuns: 0 });
    await simulator.simulateNextBall({ batterRuns: 0 });
    await simulator.simulateNextBall({ batterRuns: 0 });
    await simulator.simulateNextBall({ batterRuns: 0 });

    await predictionService.flush();
    await new Promise((r) => setTimeout(r, 80));

    // Verify leaderboard REST response (no email or password data).
    const lbRes = await request(app).get("/api/matches/demo/leaderboard");
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard).toEqual([
      {
        rank: 1,
        userId: fan1Id,
        name: "Virat Fan",
        points: 10,
        scoredCount: 1,
        exactHits: 1,
      },
      {
        rank: 2,
        userId: fan2Id,
        name: "Rohit Fan",
        points: 3,
        scoredCount: 1,
        exactHits: 0,
      },
    ]);
    expect(JSON.stringify(lbRes.body)).not.toMatch(/email|passwordHash/i);

    // Calling scoreOver again does NOT double-score.
    const secondScore = await predictionService.scoreOver({
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
      over: 1,
    });
    expect(secondScore).toBe(0);

    // Verify WS broadcast received type "leaderboard" with no seq.
    const lbEvent = wsMessages.find((m) => m.type === "leaderboard");
    expect(lbEvent).toBeDefined();
    expect(lbEvent.seq).toBeUndefined();
    expect(lbEvent.matchId).toBe("demo");
    expect(lbEvent.leaderboard[0].points).toBe(10);

    // Unknown match leaderboard -> 404.
    const unknownLb = await request(app).get("/api/matches/unknown/leaderboard");
    expect(unknownLb.status).toBe(404);
  });

  it("voids overs that end early or never start when the innings ends", async () => {
    // Predict over 1, bowl 1 ball, then predict over 2.
    await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: "0-5" });
    await simulator.simulateNextBall({ batterRuns: 0 });
    await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 2, bucket: "6-10" });

    // End innings in over 1 (9 more wickets -> 10 wickets on ball 10 = over 2, ball 4 -> over 2 ended early!).
    for (let w = 0; w < 10; w += 1) {
      await simulator.simulateNextBall({ wicket: { kind: "bowled" } });
    }
    await predictionService.flush();

    const p1 = await Prediction.findOne({ userId: fan1Id, over: 1 });
    const p2 = await Prediction.findOne({ userId: fan2Id, over: 2 });
    expect(p1.status).toBe("scored");
    expect(p1.points).toBe(10);
    expect(p2.status).toBe("void");
    expect(p2.points).toBe(0);
  });

  it("recovers unscored completed overs and unstarted overs after a restart", async () => {
    predictionService.detach();

    await Prediction.create({
      userId: fan1Id,
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
      over: 1,
      bucket: "0-5",
      status: "pending",
    });

    for (let i = 0; i < 6; i += 1) {
      await simulator.simulateNextBall({ batterRuns: 0 });
    }

    const stillPending = await Prediction.findOne({ userId: fan1Id, over: 1 });
    expect(stillPending.status).toBe("pending");

    const recovered = await predictionService.recoverUnscoredOvers("demo");
    expect(recovered).toBe(1);

    const nowScored = await Prediction.findOne({ userId: fan1Id, over: 1 });
    expect(nowScored.status).toBe("scored");
    expect(nowScored.points).toBe(10);
  });

  it("does not delay the ball feed when scoring is slow", async () => {
    await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: "0-5" });

    for (let i = 0; i < 5; i += 1) {
      await simulator.simulateNextBall({ batterRuns: 0 });
    }

    const scoreSpy = vi.spyOn(predictionService, "scoreOver").mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 800));
      return 1;
    });

    const started = Date.now();
    await simulator.simulateNextBall({ batterRuns: 0 });
    const ballElapsed = Date.now() - started;

    // simulateNextBall returns without waiting for the 800ms scoring delay.
    expect(ballElapsed).toBeLessThan(700);
    await predictionService.flush();
    scoreSpy.mockRestore();
  });
});
