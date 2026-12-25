import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { seedAdmin } from "../src/config/seedAdmin.js";
import { Ball } from "../src/models/Ball.js";
import { MatchSimulator } from "../src/simulator/matchSimulator.js";
import { DEMO_MATCH_ID } from "../src/simulator/teams.js";
import { clearTestBalls, clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-milestone-2-krikbuzz";
const TEST_ADMIN_EMAIL = "sim-admin@krikbuzz-test.local";
const TEST_ADMIN_PASSWORD = "SimAdminPassword!123";

let simulator;
let app;
let adminToken;
let fanToken;

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  if (simulator) {
    simulator.stop();
  }
  await Promise.all([clearTestBalls(), clearTestUsers()]);

  simulator = new MatchSimulator({
    matchId: DEMO_MATCH_ID,
    rng: () => 0.5,
  });
  await simulator.init();
  app = createApp({ jwtSecret: TEST_JWT_SECRET, simulator });

  await seedAdmin({
    adminEmail: TEST_ADMIN_EMAIL,
    adminPassword: TEST_ADMIN_PASSWORD,
  });

  const adminLogin = await request(app).post("/api/auth/login").send({
    email: TEST_ADMIN_EMAIL,
    password: TEST_ADMIN_PASSWORD,
  });
  adminToken = adminLogin.body.token;

  const fanSignup = await request(app).post("/api/auth/signup").send({
    name: "Sim Fan",
    email: "sim-fan@krikbuzz-test.local",
    password: "FanPassword!123",
  });
  fanToken = fanSignup.body.token;
});

afterAll(async () => {
  if (simulator) {
    simulator.stop();
  }
  await Promise.all([clearTestBalls(), clearTestUsers()]);
  await disconnectTestDb();
});

describe("Ball storage and MatchSimulator invariants", () => {
  it("enforces a unique (matchId, seq) index in MongoDB", async () => {
    const first = await simulator.simulateNextBall({ batterRuns: 1 });
    await expect(
      Ball.create({
        ...first.ball,
        timestamp: new Date(first.ball.timestamp),
      })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("serializes concurrent simulate calls through one queue with strictly increasing seq", async () => {
    const results = await Promise.all([
      simulator.simulateNextBall({ batterRuns: 1 }),
      simulator.simulateNextBall({ batterRuns: 2 }),
      simulator.simulateNextBall({ batterRuns: 4 }),
      simulator.simulateNextBall({ batterRuns: 0 }),
    ]);

    const seqs = results.map((r) => r.ball.seq);
    expect(seqs).toEqual([1, 2, 3, 4]);

    const storedCount = await Ball.countDocuments({ matchId: DEMO_MATCH_ID });
    expect(storedCount).toBe(4);
  });

  it("saves the ball to DB before emitting the 'ball' event", async () => {
    let existsInDbAtEmit = false;

    const emittedPromise = new Promise((resolve) => {
      simulator.once("ball", async (ball) => {
        const found = await Ball.findOne({ matchId: DEMO_MATCH_ID, seq: ball.seq });
        existsInDbAtEmit = Boolean(found);
        resolve(ball);
      });
    });

    await simulator.simulateNextBall({ batterRuns: 6 });
    const emitted = await emittedPromise;

    expect(emitted.type).toBe("ball");
    expect(emitted.seq).toBe(1);
    expect(existsInDbAtEmit).toBe(true);
  });

  it("does not advance state, emit, or kill the loop when a DB error occurs", async () => {
    const emitted = [];
    simulator.on("ball", (ball) => emitted.push(ball));

    const logger = { error: vi.fn() };
    const flakySim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      intervalMs: 2500,
      logger,
    });
    await flakySim.init();

    const createSpy = vi
      .spyOn(Ball, "create")
      .mockRejectedValueOnce(new Error("Simulated DB outage"));

    await expect(flakySim.simulateNextBall({ batterRuns: 4 })).rejects.toThrow(
      "Simulated DB outage"
    );
    expect(flakySim.getMatchSummary().lastSeq).toBe(0);
    expect(flakySim.getMatchSummary().scorecard.runs).toBe(0);
    expect(emitted).toHaveLength(0);

    createSpy.mockRestore();

    const ok = await flakySim.simulateNextBall({ batterRuns: 2 });
    expect(ok.ball.seq).toBe(1);
    expect(ok.match.scorecard.runs).toBe(2);
  });

  it("resumes seq and innings monotonically after restart", async () => {
    // Finish innings 1 with 10 wickets.
    for (let i = 0; i < 10; i += 1) {
      await simulator.simulateNextBall({
        batterRuns: i === 0 ? 4 : 0,
        wicket: { kind: "bowled" },
      });
    }
    expect(simulator.getMatchSummary().innings).toBe(2);
    expect(simulator.getMatchSummary().target).toBe(5);
    expect(simulator.getMatchSummary().lastSeq).toBe(10);

    // Simulate a server restart: old instance stops and releases lease.
    await simulator.stop();
    const restarted = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      rng: () => 0.5,
    });
    await restarted.init();

    expect(restarted.getMatchSummary().matchNumber).toBe(1);
    expect(restarted.getMatchSummary().innings).toBe(2);
    expect(restarted.getMatchSummary().target).toBe(5);
    expect(restarted.getMatchSummary().lastSeq).toBe(10);

    const chaseBall = await restarted.simulateNextBall({ batterRuns: 6 });
    expect(chaseBall.ball.seq).toBe(11);
    expect(chaseBall.ball.innings).toBe(2);
    expect(chaseBall.ball.inningsEnded).toBe(true);
    expect(chaseBall.ball.inningsEndReason).toBe("target_reached");
    expect(chaseBall.ball.matchEnded).toBe(true);

    // Restart again right at match boundary.
    await restarted.stop();
    const restartedAfterMatch = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      rng: () => 0.5,
    });
    await restartedAfterMatch.init();

    const match2Ball = await restartedAfterMatch.simulateNextBall({ batterRuns: 1 });
    expect(match2Ball.ball.seq).toBe(12);
    expect(match2Ball.ball.matchNumber).toBe(2);
    expect(match2Ball.ball.innings).toBe(1);
    await restartedAfterMatch.stop();
  });

  it("calculates chase target using matchNumber + innings so matches never mix", async () => {
    // Match 1, innings 1: score 50 runs before all out.
    await simulator.simulateNextBall({ batterRuns: 50 });
    for (let i = 0; i < 10; i += 1) {
      await simulator.simulateNextBall({ wicket: { kind: "bowled" } });
    }
    // Match 1, innings 2: chase and win on 1 ball.
    await simulator.simulateNextBall({ batterRuns: 60 });
    expect(simulator.getMatchSummary().matchNumber).toBe(2);
    expect(simulator.getMatchSummary().innings).toBe(1);

    // Match 2, innings 1: score only 7 runs before all out.
    await simulator.simulateNextBall({ batterRuns: 7 });
    for (let i = 0; i < 10; i += 1) {
      await simulator.simulateNextBall({ wicket: { kind: "bowled" } });
    }

    // Restart during Match 2, innings 2: target must be 8 (7 + 1), NOT 51 (50 + 1).
    const restarted = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      rng: () => 0.5,
    });
    await restarted.init();

    expect(restarted.getMatchSummary().matchNumber).toBe(2);
    expect(restarted.getMatchSummary().innings).toBe(2);
    expect(restarted.getMatchSummary().target).toBe(8);
  });

  it("rejects innings numbers other than 1 or 2 in the Ball schema and on legacy resume", async () => {
    await expect(
      Ball.create({
        type: "ball",
        matchId: DEMO_MATCH_ID,
        seq: 99,
        matchNumber: 2,
        innings: 3,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "A",
        nonStriker: "B",
        bowler: "C",
        batterRuns: 0,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
        timestamp: new Date(),
      })
    ).rejects.toThrow();

    await Ball.collection.insertOne({
      type: "ball",
      matchId: DEMO_MATCH_ID,
      seq: 100,
      matchNumber: 3,
      innings: 6,
      over: 1,
      ballInOver: 1,
      isLegal: true,
      striker: "A",
      nonStriker: "B",
      bowler: "C",
      batterRuns: 0,
      extras: 0,
      extraType: null,
      wicket: null,
      inningsEnded: false,
      inningsEndReason: null,
      matchEnded: false,
      timestamp: new Date(),
    });

    const legacySim = new MatchSimulator({ matchId: DEMO_MATCH_ID });
    await expect(legacySim.init()).rejects.toThrow(/legacy innings=6/i);
  });

  it("retains only the last 3 matches' balls and never deletes the current match", async () => {
    const baseTime = new Date("2026-12-25T00:00:00.000Z");

    await Ball.insertMany([
      {
        type: "ball",
        matchId: DEMO_MATCH_ID,
        seq: 1,
        matchNumber: 1,
        innings: 1,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "A",
        nonStriker: "B",
        bowler: "C",
        batterRuns: 1,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
        timestamp: baseTime,
      },
      {
        type: "ball",
        matchId: DEMO_MATCH_ID,
        seq: 2,
        matchNumber: 2,
        innings: 1,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "A",
        nonStriker: "B",
        bowler: "C",
        batterRuns: 2,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
        timestamp: baseTime,
      },
      {
        type: "ball",
        matchId: DEMO_MATCH_ID,
        seq: 3,
        matchNumber: 3,
        innings: 1,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "A",
        nonStriker: "B",
        bowler: "C",
        batterRuns: 4,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
        timestamp: baseTime,
      },
      {
        type: "ball",
        matchId: DEMO_MATCH_ID,
        seq: 4,
        matchNumber: 4,
        innings: 1,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "A",
        nonStriker: "B",
        bowler: "C",
        batterRuns: 0,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
        timestamp: baseTime,
      },
    ]);

    const deleted = await simulator.pruneOldMatches(4);
    expect(deleted).toBe(1);

    const remaining = await Ball.find({ matchId: DEMO_MATCH_ID }).sort({ matchNumber: 1 });
    expect(remaining.map((b) => b.matchNumber)).toEqual([2, 3, 4]);
  });
});

describe("Matches API endpoints", () => {
  it("allows only one simulator instance to hold the lease and resumes cleanly on handoff", async () => {
    const simA = new MatchSimulator({ matchId: DEMO_MATCH_ID, leaseMs: 5000 });
    const simB = new MatchSimulator({ matchId: DEMO_MATCH_ID, leaseMs: 5000 });
    await Promise.all([simA.init(), simB.init()]);

    const first = await simA.simulateNextBall({ batterRuns: 2 });
    expect(first.ball.seq).toBe(1);

    // simB cannot bowl while simA holds the lease.
    await expect(simB.simulateNextBall({ batterRuns: 4 })).rejects.toThrow(/lease/i);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(1);

    // simA releases the lease on shutdown; simB takes over and bowls seq 2.
    await simA.stop();
    const second = await simB.simulateNextBall({ batterRuns: 6 });
    expect(second.ball.seq).toBe(2);

    await simB.stop();
  });

  it("takes over within 3s when the lease owner crashes without releasing the lock", async () => {
    const simA = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      leaseMs: 1200,
      intervalMs: 2500,
      standbyPollMs: 200,
    });
    const simB = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      leaseMs: 1200,
      intervalMs: 2500,
      standbyPollMs: 200,
    });
    await Promise.all([simA.init(), simB.init()]);

    const first = await simA.simulateNextBall({ batterRuns: 1 });
    const firstTs = Date.now();
    expect(first.ball.seq).toBe(1);

    // Simulate simA crashing (do NOT call releaseLease / stop).
    simB.start();

    try {
      const takenOverBall = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error("Standby did not take over within 3s"));
        }, 3000);
        simB.on("ball", (ball) => {
          if (ball.seq === 2) {
            clearTimeout(timeout);
            resolve(ball);
          }
        });
      });

      const gapMs = Date.now() - firstTs;
      expect(takenOverBall.seq).toBe(2);
      expect(gapMs).toBeLessThanOrEqual(3000);
    } finally {
      await simB.stop();
    }
  });

  it("resyncs from DB on 11000 duplicate key instead of staying stuck at old seq", async () => {
    const sim = new MatchSimulator({ matchId: DEMO_MATCH_ID, useLock: false });
    await sim.init();

    // Another writer inserts seq 1 directly into MongoDB.
    await Ball.create({
      type: "ball",
      matchId: DEMO_MATCH_ID,
      seq: 1,
      matchNumber: 1,
      innings: 1,
      over: 1,
      ballInOver: 1,
      isLegal: true,
      striker: "Aarav Kulkarni",
      nonStriker: "Rohan Deshmukh",
      bowler: "Samarth Hegde",
      batterRuns: 4,
      extras: 0,
      extraType: null,
      wicket: null,
      inningsEnded: false,
      inningsEndReason: null,
      matchEnded: false,
      timestamp: new Date(),
    });

    // Force a single stale attempt bypassing _syncFromDbIfBehindLocked to verify 11000 recovery.
    const syncSpy = vi
      .spyOn(sim, "_syncFromDbIfBehindLocked")
      .mockResolvedValueOnce(sim.getMatchSummary());
    await expect(sim.simulateNextBall({ batterRuns: 1 })).rejects.toMatchObject({ code: 11000 });
    syncSpy.mockRestore();

    // After 11000 recovery, sim's state is synced to seq 1 and the next ball is seq 2.
    expect(sim.getMatchSummary().lastSeq).toBe(1);
    const next = await sim.simulateNextBall({ batterRuns: 1 });
    expect(next.ball.seq).toBe(2);
  });

  it("returns list of matches with current score on GET /api/matches", async () => {
    await simulator.simulateNextBall({ batterRuns: 4 });

    const res = await request(app).get("/api/matches");
    expect(res.status).toBe(200);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0]).toMatchObject({
      id: "demo",
      format: "T20",
      matchNumber: 1,
      innings: 1,
      lastSeq: 1,
      scorecard: {
        runs: 4,
        wickets: 0,
        legalBalls: 1,
        overs: "0.1",
        runRate: 24,
      },
    });

    // Also verify GET /api/matches resyncs if DB is ahead of in-memory state.
    const staleSim = new MatchSimulator({ matchId: DEMO_MATCH_ID, useLock: false });
    await staleSim.init();
    await simulator.simulateNextBall({ batterRuns: 2 });
    const staleApp = createApp({ jwtSecret: TEST_JWT_SECRET, simulator: staleSim });
    const freshRes = await request(staleApp).get("/api/matches");
    expect(freshRes.status).toBe(200);
    expect(freshRes.body.matches[0].lastSeq).toBe(2);
    expect(freshRes.body.matches[0].scorecard.runs).toBe(6);
  });

  it("filters balls ascending with since, defaults missing since to 0, rejects invalid since, and 404s unknown match", async () => {
    await simulator.simulateNextBall({ batterRuns: 1 });
    await simulator.simulateNextBall({ batterRuns: 2 });
    await simulator.simulateNextBall({ batterRuns: 6 });

    const allRes = await request(app).get("/api/matches/demo/balls");
    expect(allRes.status).toBe(200);
    expect(allRes.body.balls.map((b) => b.seq)).toEqual([1, 2, 3]);

    const filteredRes = await request(app).get("/api/matches/demo/balls?since=1");
    expect(filteredRes.status).toBe(200);
    expect(filteredRes.body.balls.map((b) => b.seq)).toEqual([2, 3]);

    const noneRes = await request(app).get("/api/matches/demo/balls?since=3");
    expect(noneRes.status).toBe(200);
    expect(noneRes.body.balls).toEqual([]);

    for (const badSince of ["-1", "abc", "1.5", ""]) {
      const badRes = await request(app).get(
        `/api/matches/demo/balls?since=${encodeURIComponent(badSince)}`
      );
      expect(badRes.status).toBe(400);
    }

    const unknownRes = await request(app).get("/api/matches/unknown/balls");
    expect(unknownRes.status).toBe(404);
  });

  it("enforces admin role and 404 on unknown match for POST /api/matches/:id/simulate", async () => {
    const fanRes = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${fanToken}`);
    expect(fanRes.status).toBe(403);

    const unknownRes = await request(app)
      .post("/api/matches/unknown/simulate")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(unknownRes.status).toBe(404);

    const adminRes = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.ball.type).toBe("ball");
    expect(adminRes.body.ball.matchId).toBe("demo");
    expect(adminRes.body.ball.seq).toBe(1);

    // If another instance holds the lease, admin simulate cannot bypass it (409).
    await simulator.releaseLease();
    const otherSim = new MatchSimulator({ matchId: DEMO_MATCH_ID, leaseMs: 5000 });
    await otherSim.init();
    expect(await otherSim.acquireOrRenewLease()).toBe(true);

    const blockedRes = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(blockedRes.status).toBe(409);
    expect(blockedRes.body.error).toMatch(/lease/i);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(1);

    await otherSim.stop();
  });

  it("keeps recent-balls cache ordered across bowling, restarts, and standby sync, and falls back to DB when older", async () => {
    const primary = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      recentCacheSize: 3,
      useLock: false,
    });
    const standby = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      recentCacheSize: 3,
      useLock: false,
    });
    await Promise.all([primary.init(), standby.init()]);

    for (let i = 1; i <= 5; i += 1) {
      await primary.simulateNextBall({ batterRuns: 1 });
    }
    expect(primary.getRecentBallsSnapshot().map((b) => b.seq)).toEqual([3, 4, 5]);

    // Standby syncs and keeps an ordered cache of the latest 3 balls.
    await standby.syncFromDbIfBehind();
    expect(standby.getRecentBallsSnapshot().map((b) => b.seq)).toEqual([3, 4, 5]);

    // Restart loads the latest 3 balls into cache, then appends ball 6 cleanly.
    const restarted = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      recentCacheSize: 3,
      useLock: false,
    });
    await restarted.init();
    expect(restarted.getRecentBallsSnapshot().map((b) => b.seq)).toEqual([3, 4, 5]);
    await restarted.simulateNextBall({ batterRuns: 2 });
    expect(restarted.getRecentBallsSnapshot().map((b) => b.seq)).toEqual([4, 5, 6]);

    // Cache hit (since=4 is inside [4, 5, 6]) -> zero DB queries.
    const findSpy = vi.spyOn(Ball, "find");
    const cachedReplay = await restarted.getReplay(DEMO_MATCH_ID, 4);
    expect(cachedReplay.source).toBe("cache");
    expect(cachedReplay.balls.map((b) => b.seq)).toEqual([5, 6]);
    expect(findSpy).not.toHaveBeenCalled();

    // Older than cache (since=1) -> falls back to MongoDB for [2, 3, 4, 5, 6].
    const dbReplay = await restarted.getReplay(DEMO_MATCH_ID, 1);
    expect(dbReplay.source).toBe("db");
    expect(dbReplay.balls.map((b) => b.seq)).toEqual([2, 3, 4, 5, 6]);
    expect(findSpy).toHaveBeenCalled();
    findSpy.mockRestore();
  });
});
