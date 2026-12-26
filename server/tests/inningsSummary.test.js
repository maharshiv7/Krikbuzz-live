import http from "node:http";
import request from "supertest";
import WebSocket from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InningsSummaryService,
  buildTemplateInningsSummary,
  computeInningsFacts,
  validateInningsSummary,
} from "../src/ai/inningsSummaryService.js";
import { QuotaManager } from "../src/ai/quotaManager.js";
import { createApp } from "../src/app.js";
import { Ball } from "../src/models/Ball.js";
import { InningsSummary } from "../src/models/InningsSummary.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID, DEMO_TEAMS } from "../src/simulator/teams.js";
import { attachWebSocketServer } from "../src/ws/wsServer.js";
import { clearTestBalls, clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-summary-g2";

let simulator;
let summaryService;
let customLlm;
let app;
let server;
let wsHub;
let baseWsUrl;
const openSockets = [];

async function bowlAllOut(batterRunsEach = 0) {
  for (let w = 0; w < 10; w += 1) {
    await simulator.simulateNextBall({
      batterRuns: batterRunsEach,
      extras: 0,
      extraType: null,
      wicket: { kind: "bowled" },
    });
  }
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

  customLlm = vi.fn(async (facts) => ({
    highlights: [
      `${facts.topBatter.name} smashed ${facts.topBatter.runs} runs off ${facts.topBatter.balls} balls.`,
      `${facts.bestBowler.name} claimed ${facts.bestBowler.wickets}/${facts.bestBowler.runs} in ${facts.bestBowler.overs} overs.`,
      `Over ${facts.biggestOver.over} erupted for ${facts.biggestOver.runs} runs (${facts.fours} fours, ${facts.sixes} sixes total).`,
    ],
  }));

  summaryService = new InningsSummaryService({
    simulator,
    customLlm,
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  summaryService.attach();

  app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    simulator,
    summaryService,
  });

  server = http.createServer(app);
  wsHub = attachWebSocketServer({
    server,
    simulator,
    summaryService,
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
  summaryService.detach();
  await summaryService.flush();
  await simulator.stop();
  await wsHub.close();
  await new Promise((resolve) => server.close(resolve));
});

afterAll(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await disconnectTestDb();
});

describe("AI innings summary validation and template", () => {
  it("rejects wrong numbers, wrong player names, and highlight counts other than 3", () => {
    const balls = [
      {
        seq: 1,
        matchNumber: 1,
        innings: 1,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Samarth Hegde",
        batterRuns: 6,
        extras: 0,
        extraType: null,
        wicket: { kind: "bowled", playerOut: "Aarav Kulkarni" },
        inningsEnded: true,
        inningsEndReason: "all_out",
      },
    ];
    const facts = computeInningsFacts({
      matchId: DEMO_MATCH_ID,
      matchNumber: 1,
      innings: 1,
      inningsBalls: balls,
      teams: DEMO_TEAMS,
    });

    expect(
      validateInningsSummary({ highlights: ["only one", "only two"] }, facts, []).valid
    ).toBe(false);
    expect(
      validateInningsSummary(
        {
          highlights: [
            "Aarav Kulkarni hit 6 runs.",
            "Samarth Hegde took 1/6 in 0.1.",
            "Over 1 scored 6.",
            "Fourth extra line should fail.",
          ],
        },
        facts
      ).valid
    ).toBe(false);

    // Wrong runs (99 instead of 6) rejected.
    expect(
      validateInningsSummary(
        {
          highlights: [
            "Aarav Kulkarni hammered 99 runs.",
            "Samarth Hegde took 1/6 in 0.1.",
            "Over 1 scored 6 runs.",
          ],
        },
        facts
      ).valid
    ).toBe(false);

    // Wrong squad player name rejected.
    expect(
      validateInningsSummary(
        {
          highlights: [
            "Kabir Nair scored 6 runs.",
            "Samarth Hegde took 1/6 in 0.1.",
            "Over 1 scored 6 runs.",
          ],
        },
        facts
      ).valid
    ).toBe(false);

    // Valid grounded 3 highlights pass, and template always yields 3 grounded highlights.
    expect(
      validateInningsSummary(
        {
          highlights: [
            "Aarav Kulkarni blasted 6 off 1 ball.",
            "Samarth Hegde picked 1/6 in 0.1 overs.",
            "Over 1 delivered 6 runs in the innings.",
          ],
        },
        facts
      ).valid
    ).toBe(true);

    const tpl = buildTemplateInningsSummary(facts);
    expect(tpl.source).toBe("template");
    expect(tpl.highlights).toHaveLength(3);
  });
});

describe("InningsSummaryService lifecycle, WS, quota, and recovery", () => {
  it("covers all_out, target_reached, and 20-over innings endings, emits WS type='summary' (no seq) without blocking balls, and replays on REST + WS reconnect", async () => {
    const ws = new WebSocket(`${baseWsUrl}/ws?matchId=demo&since=0`);
    openSockets.push(ws);
    const msgs = [];
    ws.on("message", (raw) => msgs.push(JSON.parse(raw.toString("utf8"))));
    await new Promise((resolve) => ws.once("open", resolve));

    // Slow mocked LLM (300ms) must NOT block simulating the next ball!
    customLlm.mockImplementation(async (facts) => {
      await new Promise((r) => setTimeout(r, 300));
      return {
        highlights: [
          `${facts.topBatter.name} hit ${facts.topBatter.runs} off ${facts.topBatter.balls} balls.`,
          `${facts.bestBowler.name} grabbed ${facts.bestBowler.wickets}/${facts.bestBowler.runs} in ${facts.bestBowler.overs} overs.`,
          `Over ${facts.biggestOver.over} produced ${facts.biggestOver.runs} runs (${facts.fours} fours, ${facts.sixes} sixes).`,
        ],
      };
    });

    // End Innings 1 by all_out (score 6/10 -> target 7).
    await simulator.simulateNextBall({ batterRuns: 6 });
    const t0 = Date.now();
    await bowlAllOut(0);
    const tBowl = Date.now() - t0;
    expect(tBowl).toBeLessThan(15000); // Not waiting per-ball on 300ms LLM during innings-end ball

    // Immediately simulate first ball of Innings 2 BEFORE summary LLM even finishes (~300ms) — never blocked!
    const tNext0 = Date.now();
    await simulator.simulateNextBall({ batterRuns: 4 });
    expect(Date.now() - tNext0).toBeLessThan(300);

    await summaryService.flush();
    await new Promise((r) => setTimeout(r, 100));

    const summary1 = msgs.find((m) => m.type === "summary" && m.innings === 1);
    expect(summary1).toBeDefined();
    expect(summary1.seq).toBeUndefined();
    expect(summary1.source).toBe("ai");
    expect(summary1.endReason).toBe("all_out");
    expect(summary1.highlights).toHaveLength(3);

    // Complete Innings 2 chase (target_reached: 4 + 4 = 8 >= 7).
    await simulator.simulateNextBall({ batterRuns: 4 });
    await summaryService.flush();
    await new Promise((r) => setTimeout(r, 100));

    const summary2 = msgs.find((m) => m.type === "summary" && m.innings === 2);
    expect(summary2).toBeDefined();
    expect(summary2.endReason).toBe("target_reached");
    expect(summary2.source).toBe("ai");
    expect(summary2.highlights).toHaveLength(3);

    // Verify 20-over completion (overs_completed) on Match #2 Innings 1.
    for (let i = 0; i < 120; i += 1) {
      await simulator.simulateNextBall({ batterRuns: 1 });
    }
    await summaryService.flush();
    await new Promise((r) => setTimeout(r, 100));

    const summaryOvers = msgs.find(
      (m) => m.type === "summary" && m.matchNumber === 2 && m.innings === 1
    );
    expect(summaryOvers).toBeDefined();
    expect(summaryOvers.endReason).toBe("overs_completed");
    expect(summaryOvers.highlights).toHaveLength(3);

    // REST & WS reconnect both return stored summaries without duplicates.
    const restRes = await request(app).get("/api/matches/demo/summaries");
    expect(restRes.status).toBe(200);
    expect(restRes.body.summaries.length).toBeGreaterThanOrEqual(3);

    const ws2 = new WebSocket(`${baseWsUrl}/ws?matchId=demo&since=999999`);
    openSockets.push(ws2);
    const replayed = [];
    ws2.on("message", (raw) => replayed.push(JSON.parse(raw.toString("utf8"))));
    await new Promise((resolve) => ws2.once("open", resolve));
    await new Promise((r) => setTimeout(r, 200));

    const replayedSummaries = replayed.filter((m) => m.type === "summary");
    expect(replayedSummaries.length).toBeGreaterThanOrEqual(3);
    const uniqueKeys = new Set(replayedSummaries.map((s) => `${s.matchNumber}:${s.innings}`));
    expect(uniqueKeys.size).toBe(replayedSummaries.length);
  });

  it("enforces unique index (1 summary per match+innings), falls back to template when quota/LLM fails, reserves moderation & Ask quota, and recovers missing summaries on restart", async () => {
    // End innings 1 cleanly (all out).
    await simulator.simulateNextBall({ batterRuns: 4 });
    await bowlAllOut(0);
    await summaryService.flush();

    const countBefore = await InningsSummary.countDocuments({
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
    });
    expect(countBefore).toBe(1);

    // Re-running ensureSummaryForInnings or duplicate DB insert fails safely / keeps 1 doc.
    const dup = await summaryService.ensureSummaryForInnings({
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
    });
    expect(dup).toBeNull();
    expect(
      await InningsSummary.countDocuments({ matchId: "demo", matchNumber: 1, innings: 1 })
    ).toBe(1);

    // Delete summary to simulate crash before summary persisted, then restart & recover.
    await InningsSummary.deleteMany({ matchId: "demo", matchNumber: 1, innings: 1 });
    customLlm.mockResolvedValueOnce({ highlights: ["bad output only"] }); // Rejected -> template!
    const recoveredCount = await summaryService.recoverMissingSummaries("demo");
    expect(recoveredCount).toBe(1);

    const recoveredDoc = await InningsSummary.findOne({
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
    }).lean();
    expect(recoveredDoc.source).toBe("template");
    expect(recoveredDoc.highlights).toHaveLength(3);

    // Standby simulator without bowling lock skips summary generation.
    const standbySim = {
      matchId: "demo",
      isBowlingOwner: () => false,
    };
    const standbyService = new InningsSummaryService({
      simulator: standbySim,
      customLlm: vi.fn(),
    });
    expect(await standbyService.recoverMissingSummaries("demo")).toBe(0);

    // Quota reservation: summary cannot consume slots reserved for moderation & Ask.
    const testDate = new Date("2099-01-02T00:00:00.000Z");
    const quota = new QuotaManager({
      dailyLimit: 5,
      reservedModeration: 2,
      reservedAsk: 2,
    });
    expect((await quota.consume("summary", { date: testDate })).allowed).toBe(true); // 1 surplus slot
    expect((await quota.consume("summary", { date: testDate })).allowed).toBe(false);
    expect((await quota.consume("moderation", { date: testDate })).allowed).toBe(true);
    expect((await quota.consume("moderation", { date: testDate })).allowed).toBe(true);
    expect((await quota.consume("ask", { date: testDate })).allowed).toBe(true);
    expect((await quota.consume("ask", { date: testDate })).allowed).toBe(true);
  });
});
