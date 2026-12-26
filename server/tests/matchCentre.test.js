import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { Match } from "../src/models/Match.js";
import { PredictionService } from "../src/predictions/predictionService.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID, DEMO_TEAMS } from "../src/simulator/teams.js";
import { computeWinProbability } from "../src/simulator/winProbability.js";
import { clearTestBalls, clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-match-centre";

let simulator;
let predictionService;
let app;
let fanToken;
let adminToken;

async function bowlWickets(count) {
  for (let i = 0; i < count; i += 1) {
    await simulator.simulateNextBall({
      batterRuns: 0,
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

  const fanRes = await request(app).post("/api/auth/signup").send({
    name: "Match Fan",
    email: "mcfan@example.com",
    password: "FanPassword!123",
  });
  fanToken = fanRes.body.token;

  const { seedAdmin } = await import("../src/config/seedAdmin.js");
  await seedAdmin({
    adminEmail: "mcadmin@example.com",
    adminPassword: "AdminPassword!123",
  });
  const adminRes = await request(app).post("/api/auth/login").send({
    email: "mcadmin@example.com",
    password: "AdminPassword!123",
  });
  adminToken = adminRes.body.token;
});

afterEach(async () => {
  predictionService.detach();
  await predictionService.flush();
  await simulator.stop();
});

afterAll(async () => {
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await disconnectTestDb();
});

describe("Win probability calculator (deterministic, no LLM)", () => {
  it("totals 100 across 1st innings, chase, all out, tie, and match end and labels estimate", () => {
    const start = computeWinProbability({
      teams: DEMO_TEAMS,
      matchNumber: 1,
      innings: 1,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      status: "live",
    });
    expect(start.label).toMatch(/estimate/i);
    expect(start.teams[0].probability).toBe(50);
    expect(start.teams[1].probability).toBe(50);

    // Chasing team ahead in 2nd innings.
    const chase = computeWinProbability({
      teams: DEMO_TEAMS,
      matchNumber: 1,
      innings: 2,
      runs: 120,
      wickets: 2,
      legalBalls: 72,
      target: 140,
      status: "live",
    });
    expect(chase.teams[0].probability + chase.teams[1].probability).toBe(100);
    expect(chase.teams[1].probability).toBeGreaterThan(chase.teams[0].probability);

    // All out short of target -> defending 100, chasing 0.
    const allOutLoss = computeWinProbability({
      teams: DEMO_TEAMS,
      matchNumber: 1,
      innings: 2,
      runs: 130,
      wickets: 10,
      legalBalls: 95,
      target: 140,
      status: "live",
    });
    expect(allOutLoss.teams[0].probability).toBe(100);
    expect(allOutLoss.teams[1].probability).toBe(0);

    // Exact tie at match end (runs === target - 1, all out / overs done).
    const tie = computeWinProbability({
      teams: DEMO_TEAMS,
      matchNumber: 1,
      innings: 2,
      runs: 139,
      wickets: 10,
      legalBalls: 110,
      target: 140,
      status: "live",
    });
    expect(tie.teams[0].probability).toBe(50);
    expect(tie.teams[1].probability).toBe(50);

    // Completed match win -> 100 / 0.
    const ended = computeWinProbability({
      teams: DEMO_TEAMS,
      matchNumber: 1,
      innings: 2,
      status: "completed",
      innings1Runs: 150,
      innings2Score: { runs: 152, wickets: 4, legalBalls: 108 },
    });
    expect(ended.teams[0].probability).toBe(0);
    expect(ended.teams[1].probability).toBe(100);
  });
});

describe("Match Centre API: Playing XI, completed matches, and prediction lock", () => {
  it("stores Playing XI with the match in MongoDB and exposes it in GET /api/matches", async () => {
    const storedMatch = await Match.findOne({ matchId: "demo", matchNumber: 1 }).lean();
    expect(storedMatch).not.toBeNull();
    expect(storedMatch.teams[0].players).toEqual(DEMO_TEAMS[0].players);
    expect(storedMatch.teams[1].players).toEqual(DEMO_TEAMS[1].players);

    const res = await request(app).get("/api/matches");
    expect(res.status).toBe(200);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0].teams[0].players).toHaveLength(11);
    expect(res.body.matches[0].teams[1].players).toHaveLength(11);
    expect(res.body.matches[0].winProbability.label).toMatch(/estimate/i);
  });

  it("returns only demo from GET /api/matches across match loops and rejects removed/unknown match IDs with 404", async () => {
    // Complete Match 1: Team 1 scores 12 runs (all out); Team 2 chases 13 in 3 sixes.
    await simulator.simulateNextBall({ batterRuns: 6, extras: 0, extraType: null, wicket: null });
    await simulator.simulateNextBall({ batterRuns: 6, extras: 0, extraType: null, wicket: null });
    await bowlWickets(10);

    await simulator.simulateNextBall({ batterRuns: 6, extras: 0, extraType: null, wicket: null });
    await simulator.simulateNextBall({ batterRuns: 6, extras: 0, extraType: null, wicket: null });
    const matchEndRes = await simulator.simulateNextBall({
      batterRuns: 6,
      extras: 0,
      extraType: null,
      wicket: null,
    });
    expect(matchEndRes.ball.matchEnded).toBe(true);

    // Start Match 2 with 1 ball.
    await simulator.simulateNextBall({ batterRuns: 1, extras: 0, extraType: null, wicket: null });

    const matchesRes = await request(app).get("/api/matches");
    expect(matchesRes.status).toBe(200);
    expect(matchesRes.body.matches).toHaveLength(1);
    expect(matchesRes.body.matches[0].id).toBe("demo");
    expect(matchesRes.body.matches[0].status).toBe("live");
    expect(matchesRes.body.matches[0].matchNumber).toBe(2);

    // Old/removed/unknown match IDs (demo-m1, match2, match3) all return 404.
    for (const removedId of ["demo-m1", "match2", "match3", "unknown"]) {
      const ballsRes = await request(app).get(`/api/matches/${removedId}/balls?since=0`);
      expect(ballsRes.status).toBe(404);

      const lbRes = await request(app).get(`/api/matches/${removedId}/leaderboard`);
      expect(lbRes.status).toBe(404);

      const sumRes = await request(app).get(`/api/matches/${removedId}/summaries`);
      expect(sumRes.status).toBe(404);

      const predRes = await request(app)
        .post(`/api/matches/${removedId}/predictions`)
        .set("Authorization", `Bearer ${fanToken}`)
        .send({ innings: 1, over: 1, bucket: "6-10" });
      expect(predRes.status).toBe(404);

      const simRes = await request(app)
        .post(`/api/matches/${removedId}/simulate`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(simRes.status).toBe(404);
    }
  });
});
