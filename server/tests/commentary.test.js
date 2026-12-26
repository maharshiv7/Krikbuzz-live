import http from "node:http";
import request from "supertest";
import WebSocket from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CommentaryService,
  buildTemplateCommentary,
  validateCommentaryLine,
} from "../src/ai/commentaryService.js";
import { QuotaManager } from "../src/ai/quotaManager.js";
import { createApp } from "../src/app.js";
import { Ball } from "../src/models/Ball.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID } from "../src/simulator/teams.js";
import { attachWebSocketServer } from "../src/ws/wsServer.js";
import { clearTestBalls, clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-commentary-m6";

let simulator;
let commentaryService;
let customLlm;
let watching = true;
let app;
let server;
let wsHub;
let baseWsUrl;
const openSockets = [];

function waitForOpen(ws) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) return resolve();
    ws.once("open", resolve);
    ws.once("error", reject);
  });
}

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  watching = true;

  simulator = new MatchSimulator({
    matchId: DEMO_MATCH_ID,
    useLock: false,
    rng: () => 0.5,
  });
  await simulator.init();

  customLlm = vi.fn(async (ball) => ({
    line: `Cracking boundary, ${ball.striker} hits ${ball.bowler} for ${ball.batterRuns} runs!`,
  }));

  commentaryService = new CommentaryService({
    simulator,
    hasWatchers: () => watching,
    customLlm,
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  commentaryService.attach();

  app = createApp({ jwtSecret: TEST_JWT_SECRET, simulator });
  server = http.createServer(app);
  wsHub = attachWebSocketServer({
    server,
    simulator,
    commentaryService,
    pingIntervalMs: 60_000,
    logger: { error: vi.fn() },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  baseWsUrl = `ws://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  while (openSockets.length > 0) {
    const ws = openSockets.pop();
    if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
  }
  commentaryService.detach();
  await commentaryService.flush();
  await simulator.stop();
  await wsHub.close();
  await new Promise((r) => server.close(r));
});

afterAll(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await disconnectTestDb();
});

describe("AI ball commentary validation", () => {
  const baseBall = {
    seq: 1,
    over: 1,
    ballInOver: 1,
    isLegal: true,
    striker: "Aarav Kulkarni",
    nonStriker: "Rohan Deshmukh",
    bowler: "Samarth Hegde",
    batterRuns: 1,
    extras: 0,
    extraType: null,
    wicket: null,
  };

  it("rejects wrong runs, wrong player names, fake wickets, and invented cumulative scores", () => {
    expect(
      validateCommentaryLine("FOUR! Aarav Kulkarni hammers Samarth Hegde!", baseBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("Aarav Kulkarni takes 3 runs off Samarth Hegde.", baseBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("Ishaan Verma takes 1 run off Samarth Hegde.", baseBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("OUT! Aarav Kulkarni is caught off Samarth Hegde!", baseBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("Aarav Kulkarni takes 1 run off Samarth Hegde, score moves to 120/3.", baseBall).valid
    ).toBe(false);

    // Wicket validation: must name playerOut and must not claim wrong dismissal kind.
    const lbwBall = {
      ...baseBall,
      batterRuns: 0,
      wicket: { kind: "lbw", playerOut: "Aarav Kulkarni" },
    };
    expect(
      validateCommentaryLine("Aarav Kulkarni is caught by Samarth Hegde!", lbwBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("OUT! Aarav Kulkarni is trapped lbw by Samarth Hegde!", lbwBall).valid
    ).toBe(true);

    // Valid line passes.
    expect(
      validateCommentaryLine("Aarav Kulkarni clips Samarth Hegde for 1 run.", baseBall).valid
    ).toBe(true);

    // Rejects multi-line output, dot-word on scoring ball, wrong run word, and invented extras.
    expect(
      validateCommentaryLine("Aarav Kulkarni plays Samarth Hegde\nSecond line", baseBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("Dot ball from Samarth Hegde to Aarav Kulkarni.", baseBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("SIX! Aarav Kulkarni hits Samarth Hegde!", baseBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("Wide ball from Samarth Hegde to Aarav Kulkarni!", baseBall).valid
    ).toBe(false);

    // Extras must match exact extraType and template builder stays accurate.
    const wideBall = { ...baseBall, isLegal: false, batterRuns: 0, extras: 1, extraType: "wide" };
    expect(
      validateCommentaryLine("Samarth Hegde bowls a delivery to Aarav Kulkarni.", wideBall).valid
    ).toBe(false);
    expect(
      validateCommentaryLine("Wide ball from Samarth Hegde, 1 run added.", wideBall).valid
    ).toBe(true);

    const tpl = buildTemplateCommentary({
      ...baseBall,
      batterRuns: 4,
      extras: 1,
      extraType: "noball",
      isLegal: false,
    });
    expect(tpl).toContain("No-ball");
    expect(tpl).toContain("Samarth Hegde");
    expect(tpl).toContain("Aarav Kulkarni");
    expect(tpl).toContain("5 total runs");
  });
});

describe("CommentaryService + WS + persistence + quota", () => {
  it("runs after ball emission without blocking feed, saves to DB, emits WS type='commentary' with ballSeq (no seq), and survives refresh", async () => {
    customLlm.mockImplementationOnce(async (ball) => {
      await new Promise((r) => setTimeout(r, 450));
      return {
        line: `FOUR! ${ball.striker} drives ${ball.bowler} cleanly for 4 runs.`,
      };
    });

    const ws = new WebSocket(`${baseWsUrl}/ws?matchId=demo&since=0`);
    openSockets.push(ws);
    const msgs = [];
    ws.on("message", (raw) => msgs.push(JSON.parse(raw.toString("utf8"))));
    await waitForOpen(ws);

    const t0 = Date.now();
    const { ball } = await simulator.simulateNextBall({ batterRuns: 4 });
    const simElapsed = Date.now() - t0;

    // Feed never waits for the 450ms LLM call.
    expect(simElapsed).toBeLessThan(400);

    await commentaryService.flush();
    await new Promise((r) => setTimeout(r, 80));

    const ballMsg = msgs.find((m) => m.type === "ball" && m.seq === ball.seq);
    const commMsg = msgs.find(
      (m) => m.type === "commentary" && m.ballSeq === ball.seq
    );
    expect(ballMsg).toBeDefined();
    expect(commMsg).toBeDefined();
    expect(commMsg.seq).toBeUndefined();
    expect(commMsg.commentarySource).toBe("ai");
    expect(commMsg.commentary).toContain("FOUR!");

    // Saved with the ball in MongoDB & returned on API refresh / WS reconnect.
    const apiRes = await request(app).get("/api/matches/demo/balls?since=0");
    expect(apiRes.status).toBe(200);
    expect(apiRes.body.balls[0].commentary).toBe(commMsg.commentary);
    expect(apiRes.body.balls[0].commentarySource).toBe("ai");
  });

  it("falls back to template commentary and marks source='template' when LLM returns wrong facts", async () => {
    customLlm.mockResolvedValueOnce({
      line: "SIX! Ishaan Verma hits a huge maximum!",
    });

    const { ball } = await simulator.simulateNextBall({ batterRuns: 1 });
    await commentaryService.flush();

    const stored = await Ball.findOne({ matchId: "demo", seq: ball.seq }).lean();
    expect(stored.commentarySource).toBe("template");
    expect(stored.commentary).toBe(buildTemplateCommentary(ball));
  });

  it("skips LLM when no one is watching or on a standby instance without lease, and drops intermediate backlog", async () => {
    // 1. Not watching -> no LLM call.
    watching = false;
    await simulator.simulateNextBall({ batterRuns: 2 });
    await commentaryService.flush();
    expect(customLlm).toHaveBeenCalledTimes(0);

    // 2. Standby instance without lease -> no LLM call.
    watching = true;
    const ownerSim = new MatchSimulator({ matchId: DEMO_MATCH_ID, leaseMs: 5000 });
    const standbySim = new MatchSimulator({ matchId: DEMO_MATCH_ID, leaseMs: 5000 });
    await Promise.all([ownerSim.init(), standbySim.init()]);
    await ownerSim.acquireOrRenewLease();
    expect(standbySim.isBowlingOwner()).toBe(false);

    const standbyComm = new CommentaryService({
      simulator: standbySim,
      hasWatchers: () => true,
      customLlm,
    });
    standbyComm.attach();
    standbySim.emit("ball", {
      type: "ball",
      matchId: DEMO_MATCH_ID,
      seq: 99,
      over: 1,
      ballInOver: 1,
      striker: "Aarav Kulkarni",
      nonStriker: "Rohan Deshmukh",
      bowler: "Samarth Hegde",
      batterRuns: 1,
      extras: 0,
      extraType: null,
      wicket: null,
    });
    await standbyComm.flush();
    standbyComm.detach();
    expect(customLlm).toHaveBeenCalledTimes(0);
    await ownerSim.stop();
    await standbySim.stop();

    // 3. No growing backlog: while ball 1 is in-flight, balls 2, 3, 4 replace pending slot -> 2 calls total (1st & 4th).
    let releaseFirst;
    const firstGate = new Promise((r) => {
      releaseFirst = r;
    });
    let callIdx = 0;
    customLlm.mockImplementation(async (ball) => {
      callIdx += 1;
      if (callIdx === 1) {
        await firstGate;
      }
      return {
        line: `${ball.striker} takes ${ball.batterRuns} runs off ${ball.bowler}.`,
      };
    });

    await simulator.simulateNextBall({ batterRuns: 2 });
    await simulator.simulateNextBall({ batterRuns: 2 });
    await simulator.simulateNextBall({ batterRuns: 2 });
    const fourth = await simulator.simulateNextBall({ batterRuns: 2 });
    releaseFirst();
    await commentaryService.flush();

    expect(customLlm).toHaveBeenCalledTimes(2);
    expect(customLlm.mock.calls[1][0].batterRuns).toBe(fourth.ball.batterRuns);
  });

  it("reserves daily quota for moderation and Ask so commentary cannot exhaust their slice", async () => {
    const quota = new QuotaManager({
      dailyLimit: 5,
      reservedModeration: 2,
      reservedAsk: 2,
    });

    // Only 1 surplus call is available for commentary (5 - 2 - 2 = 1).
    expect((await quota.consume("commentary")).allowed).toBe(true);
    expect((await quota.consume("commentary")).allowed).toBe(false);

    // Moderation and Ask still get their reserved slices!
    expect((await quota.consume("moderation")).allowed).toBe(true);
    expect((await quota.consume("moderation")).allowed).toBe(true);
    expect((await quota.consume("ask")).allowed).toBe(true);
    expect((await quota.consume("ask")).allowed).toBe(true);
    expect((await quota.consume("ask")).allowed).toBe(false);
  });
});
