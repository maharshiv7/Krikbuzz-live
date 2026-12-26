import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { Ball, toPublicBall } from "../models/Ball.js";
import { InningsSummary } from "../models/InningsSummary.js";
import { Match } from "../models/Match.js";
import { SimulatorLock } from "../models/SimulatorLock.js";
import { AppError } from "../utils/AppError.js";
import {
  advanceAfterInningsEnd,
  applyDelivery,
  buildStateFromBalls,
  computeScorecard,
  createInitialMatchState,
  generateDelivery,
  getTeamsForInnings,
} from "./cricketRules.js";
import { DEMO_MATCH_ID, DEMO_TEAMS } from "./teams.js";
import { computeWinProbability } from "./winProbability.js";

export function formatMatchResult({ teams, matchNumber, innings1Score, innings2Score }) {
  const { battingTeam: team1 } = getTeamsForInnings(teams, matchNumber, 1);
  const { battingTeam: team2 } = getTeamsForInnings(teams, matchNumber, 2);
  const r1 = innings1Score?.runs ?? 0;
  const r2 = innings2Score?.runs ?? 0;
  const w2 = innings2Score?.wickets ?? 0;

  if (r2 > r1) {
    const wicketsLeft = Math.max(1, 10 - w2);
    return {
      winner: team2.name,
      text: `${team2.name} won by ${wicketsLeft} ${wicketsLeft === 1 ? "wicket" : "wickets"}`,
    };
  }
  if (r1 > r2) {
    const margin = r1 - r2;
    return {
      winner: team1.name,
      text: `${team1.name} won by ${margin} ${margin === 1 ? "run" : "runs"}`,
    };
  }
  return {
    winner: null,
    text: `Match tied (${r1} runs each)`,
  };
}

function summarizeInningsBalls(balls) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  for (const b of balls) {
    runs += (b.batterRuns || 0) + (b.extras || 0);
    if (b.wicket) wickets += 1;
    if (b.isLegal) legalBalls += 1;
  }
  return { runs, wickets, legalBalls };
}

export const DEFAULT_BALL_INTERVAL_MS = 2500;
export const DEFAULT_MAX_RETAINED_MATCHES = 3;
export const DEFAULT_LEASE_MS = 2200;
export const DEFAULT_STANDBY_POLL_MS = 350;
export const DEFAULT_RECENT_CACHE_SIZE = 200;

export class MatchSimulator extends EventEmitter {
  constructor({
    matchId = DEMO_MATCH_ID,
    teams = DEMO_TEAMS,
    ballModel = Ball,
    matchModel = Match,
    lockModel = SimulatorLock,
    useLock = true,
    leaseMs = DEFAULT_LEASE_MS,
    standbyPollMs = DEFAULT_STANDBY_POLL_MS,
    recentCacheSize = DEFAULT_RECENT_CACHE_SIZE,
    ownerId = crypto.randomUUID(),
    intervalMs = DEFAULT_BALL_INTERVAL_MS,
    maxRetainedMatches = DEFAULT_MAX_RETAINED_MATCHES,
    rng = Math.random,
    logger = console,
  } = {}) {
    super();
    this.matchId = matchId;
    this.teams = teams;
    this._ballModel = ballModel;
    this._matchModel = matchModel;
    this._lockModel = lockModel;
    this._useLock = useLock;
    this._leaseMs = leaseMs;
    this._standbyPollMs = standbyPollMs;
    this._recentCacheSize = Math.max(0, recentCacheSize);
    this.ownerId = ownerId;
    this.intervalMs = intervalMs;
    this.maxRetainedMatches = maxRetainedMatches;
    this._rng = rng;
    this._logger = logger;

    this._state = null;
    this._lastBall = null;
    this._firstInningsScore = null;
    this._completedMatches = [];
    this._lastEmittedSeq = 0;
    this._recentBalls = [];
    this._cacheInitialized = false;
    this._timer = null;
    this._leaseTimer = null;
    this._hasLease = false;
    this._running = false;
    this._queue = Promise.resolve();
  }

  parseMatchRef(id) {
    if (!id || typeof id !== "string") {
      return null;
    }
    if (id === this.matchId) {
      return { isLive: true, matchId: this.matchId, matchNumber: null };
    }
    const prefix = `${this.matchId}-m`;
    if (id.startsWith(prefix)) {
      const rawNum = id.slice(prefix.length);
      if (/^\d+$/.test(rawNum)) {
        const matchNumber = Number(rawNum);
        const completed = this._completedMatches.find(
          (m) => m.matchNumber === matchNumber
        );
        if (completed) {
          return {
            isLive: false,
            matchId: this.matchId,
            matchNumber,
            summary: completed,
          };
        }
      }
    }
    return null;
  }

  hasMatch(matchId) {
    return Boolean(this.parseMatchRef(matchId));
  }

  getMatchById(matchId) {
    const ref = this.parseMatchRef(matchId);
    if (!ref) return null;
    if (ref.isLive) return this.getMatchSummary();
    return ref.summary;
  }

  isBowlingOwner() {
    return !this._useLock || this._hasLease;
  }

  updateBallCommentary(seq, { commentary, commentarySource }) {
    if (this._lastBall && this._lastBall.seq === seq) {
      this._lastBall = {
        ...this._lastBall,
        commentary: commentary ?? null,
        commentarySource: commentarySource ?? null,
      };
    }

    if (this._cacheInitialized && this._recentBalls.length > 0) {
      const idx = this._recentBalls.findIndex((b) => b.seq === seq);
      if (idx !== -1) {
        this._recentBalls[idx] = {
          ...this._recentBalls[idx],
          commentary: commentary ?? null,
          commentarySource: commentarySource ?? null,
        };
      }
    }
  }

  async acquireOrRenewLease() {
    if (!this._useLock || !this._lockModel) {
      return true;
    }

    const now = new Date();
    const leaseUntil = new Date(now.getTime() + this._leaseMs);

    try {
      const lock = await this._lockModel.findOneAndUpdate(
        {
          matchId: this.matchId,
          $or: [{ ownerId: this.ownerId }, { leaseUntil: { $lte: now } }],
        },
        {
          $set: {
            ownerId: this.ownerId,
            leaseUntil,
          },
          $setOnInsert: {
            matchId: this.matchId,
          },
        },
        {
          upsert: true,
          returnDocument: "after",
        }
      );

      const acquired = lock?.ownerId === this.ownerId;
      this._hasLease = acquired;
      return acquired;
    } catch (error) {
      // Duplicate key (11000) means another instance won the initial upsert race.
      if (error?.code === 11000) {
        this._hasLease = false;
        return false;
      }
      throw error;
    }
  }

  async releaseLease() {
    this._hasLease = false;
    if (!this._useLock || !this._lockModel) {
      return;
    }
    try {
      await this._lockModel.deleteOne({
        matchId: this.matchId,
        ownerId: this.ownerId,
      });
    } catch (error) {
      this._logger.error(
        `Failed to release simulator lease for "${this.matchId}":`,
        error?.message || error
      );
    }
  }

  async getLatestSeq(matchId = this.matchId) {
    if (!this.hasMatch(matchId)) {
      return null;
    }
    const latest = await this._ballModel
      .findOne({ matchId })
      .sort({ seq: -1 })
      .select("seq")
      .lean();
    return latest?.seq ?? 0;
  }

  async syncFromDbIfBehind({ emitNewBalls = true } = {}) {
    return this._enqueue(() => this._syncFromDbIfBehindLocked({ emitNewBalls }));
  }

  async _syncFromDbIfBehindLocked({ emitNewBalls = true } = {}) {
    if (!this._state) {
      await this.init();
      return this.getMatchSummary();
    }

    const dbLatestSeq = await this.getLatestSeq(this.matchId);
    const upToDateForState = dbLatestSeq <= this._state.seq;
    const upToDateForEmit = !emitNewBalls || dbLatestSeq <= this._lastEmittedSeq;
    if (upToDateForState && upToDateForEmit) {
      return this.getMatchSummary();
    }

    if (!upToDateForState) {
      await this.init({ updateEmittedSeq: false });
    }

    if (emitNewBalls) {
      const newBalls = await this.getBallsSince(this.matchId, this._lastEmittedSeq);
      for (const ball of newBalls) {
        if (ball.seq > this._lastEmittedSeq) {
          this._appendToCache(ball);
          this._lastEmittedSeq = ball.seq;
          this.emit("ball", ball);
        }
      }
    }

    return this.getMatchSummary();
  }

  _appendToCache(publicBall) {
    if (!this._cacheInitialized || this._recentCacheSize === 0) {
      return;
    }

    if (this._recentBalls.length > 0) {
      const lastCachedSeq = this._recentBalls[this._recentBalls.length - 1].seq;
      if (publicBall.seq <= lastCachedSeq) {
        return;
      }
      if (publicBall.seq !== lastCachedSeq + 1) {
        // Never keep a gappy cache; force DB fallback until next init.
        this._recentBalls = [];
        this._cacheInitialized = false;
        return;
      }
    }

    this._recentBalls.push(publicBall);
    if (this._recentBalls.length > this._recentCacheSize) {
      this._recentBalls.shift();
    }
  }

  getRecentBallsSnapshot() {
    return this._recentBalls.slice();
  }

  async init({ updateEmittedSeq = true } = {}) {
    const latest = await this._ballModel
      .findOne({ matchId: this.matchId })
      .sort({ seq: -1 })
      .lean();

    if (!latest) {
      this._state = createInitialMatchState({
        matchId: this.matchId,
        teams: this.teams,
        rng: this._rng,
      });
      this._lastBall = null;
      this._firstInningsScore = null;
      this._completedMatches = [];
      this._recentBalls = [];
      this._cacheInitialized = this._recentCacheSize > 0;
      if (updateEmittedSeq) {
        this._lastEmittedSeq = Math.max(this._lastEmittedSeq, 0);
      }
      await this._upsertMatchDoc(this._state.matchNumber, { status: "live" });
      return this.getMatchSummary();
    }

    if (latest.innings !== 1 && latest.innings !== 2) {
      throw new Error(
        `Stored ball seq=${latest.seq} for match "${this.matchId}" has legacy innings=${latest.innings} (expected 1 or 2). Clear the demo balls collection before restarting.`
      );
    }

    const inningsBalls = await this._ballModel
      .find({
        matchId: this.matchId,
        matchNumber: latest.matchNumber,
        innings: latest.innings,
      })
      .sort({ seq: 1 })
      .lean();

    let previousInningsRuns = null;
    let firstInningsMeta = null;
    if (latest.innings === 2) {
      const prevBalls = await this._ballModel
        .find({
          matchId: this.matchId,
          matchNumber: latest.matchNumber,
          innings: 1,
        })
        .select("batterRuns extras wicket isLegal")
        .lean();
      const s1 = summarizeInningsBalls(prevBalls);
      previousInningsRuns = s1.runs;
      const { battingTeam: team1 } = getTeamsForInnings(this.teams, latest.matchNumber, 1);
      firstInningsMeta = {
        team: team1.name,
        shortName: team1.shortName,
        ...computeScorecard(s1),
      };
    }

    const rebuilt = buildStateFromBalls({
      matchId: this.matchId,
      teams: this.teams,
      inningsBalls,
      previousInningsRuns,
      rng: this._rng,
    });

    if (rebuilt.inningsEnded && rebuilt.innings === 1) {
      const { battingTeam: team1 } = getTeamsForInnings(this.teams, latest.matchNumber, 1);
      this._firstInningsScore = {
        team: team1.name,
        shortName: team1.shortName,
        ...computeScorecard({
          runs: rebuilt.runs,
          wickets: rebuilt.wickets,
          legalBalls: rebuilt.legalBalls,
        }),
      };
    } else if (!rebuilt.inningsEnded && latest.innings === 2) {
      this._firstInningsScore = firstInningsMeta;
    } else {
      this._firstInningsScore = null;
    }

    this._state = rebuilt.inningsEnded
      ? advanceAfterInningsEnd(rebuilt, this.teams, this._rng)
      : rebuilt;
    this._lastBall = toPublicBall(latest);
    if (updateEmittedSeq) {
      this._lastEmittedSeq = Math.max(this._lastEmittedSeq, this._state.seq);
    }

    if (this._recentCacheSize > 0) {
      const recentDocs = await this._ballModel
        .find({ matchId: this.matchId })
        .sort({ seq: -1 })
        .limit(this._recentCacheSize)
        .lean();
      this._recentBalls = recentDocs.reverse().map(toPublicBall);
      this._cacheInitialized = true;
    } else {
      this._recentBalls = [];
      this._cacheInitialized = false;
    }

    await this._upsertMatchDoc(this._state.matchNumber, { status: "live" });
    await this._refreshCompletedMatches();

    return this.getMatchSummary();
  }

  async _upsertMatchDoc(matchNumber, { status = "live", resultText = null, winner = null, teams = this.teams } = {}) {
    if (!this._matchModel || !matchNumber) {
      return;
    }
    try {
      const serializedTeams = teams.map((team) => ({
        name: team.name,
        shortName: team.shortName,
        players: [...(team.players || [])],
      }));
      await this._matchModel.findOneAndUpdate(
        { matchId: this.matchId, matchNumber },
        {
          $set: {
            format: "T20",
            status,
            teams: serializedTeams,
            resultText,
            winner,
          },
          $setOnInsert: {
            matchId: this.matchId,
            matchNumber,
          },
        },
        { upsert: true }
      );
    } catch (error) {
      this._logger?.warn?.(
        `[sim] Could not persist Match metadata for matchNumber=${matchNumber}:`,
        error?.message || error
      );
    }
  }

  async _refreshCompletedMatches() {
    if (!this._state) {
      this._completedMatches = [];
      return [];
    }

    const currentMatchNumber = this._state.matchNumber;
    if (currentMatchNumber <= 1) {
      this._completedMatches = [];
      return [];
    }

    const storedBalls = await this._ballModel
      .find({
        matchId: this.matchId,
        matchNumber: { $lt: currentMatchNumber },
      })
      .sort({ seq: 1 })
      .lean();

    if (storedBalls.length === 0) {
      this._completedMatches = [];
      return [];
    }

    const matchDocs = this._matchModel
      ? await this._matchModel
          .find({
            matchId: this.matchId,
            matchNumber: { $lt: currentMatchNumber },
          })
          .lean()
      : [];
    const metaByNumber = new Map(matchDocs.map((m) => [m.matchNumber, m]));

    const byMatchNumber = new Map();
    for (const ball of storedBalls) {
      if (!byMatchNumber.has(ball.matchNumber)) {
        byMatchNumber.set(ball.matchNumber, []);
      }
      byMatchNumber.get(ball.matchNumber).push(ball);
    }

    const completed = [];
    const numbersDesc = Array.from(byMatchNumber.keys()).sort((a, b) => b - a);
    for (const num of numbersDesc) {
      const mBalls = byMatchNumber.get(num);
      const last = mBalls[mBalls.length - 1];
      if (!last?.matchEnded) {
        continue;
      }

      const meta = metaByNumber.get(num);
      const teams = (meta?.teams?.length === 2 ? meta.teams : this.teams).map((team) => ({
        name: team.name,
        shortName: team.shortName,
        players: [...(team.players || [])],
      }));

      const inn1Balls = mBalls.filter((b) => b.innings === 1);
      const inn2Balls = mBalls.filter((b) => b.innings === 2);
      const s1 = summarizeInningsBalls(inn1Balls);
      const s2 = summarizeInningsBalls(inn2Balls);
      const target = inn1Balls.length > 0 ? s1.runs + 1 : null;

      const { battingTeam: team1 } = getTeamsForInnings(teams, num, 1);
      const { battingTeam: team2 } = getTeamsForInnings(teams, num, 2);

      const scorecard1 = computeScorecard({ ...s1, target: null });
      const scorecard2 = computeScorecard({ ...s2, target });
      const result = formatMatchResult({
        teams,
        matchNumber: num,
        innings1Score: scorecard1,
        innings2Score: scorecard2,
      });

      const winProbability = computeWinProbability({
        teams,
        matchNumber: num,
        innings: 2,
        runs: scorecard2.runs,
        wickets: scorecard2.wickets,
        legalBalls: scorecard2.legalBalls,
        target,
        status: "completed",
        innings1Runs: scorecard1.runs,
        innings2Score: scorecard2,
      });

      if (!meta || meta.status !== "completed" || meta.resultText !== result.text) {
        await this._upsertMatchDoc(num, {
          status: "completed",
          resultText: result.text,
          winner: result.winner,
          teams,
        });
      }

      completed.push({
        id: `${this.matchId}-m${num}`,
        parentMatchId: this.matchId,
        format: "T20",
        status: "completed",
        teams,
        matchNumber: num,
        innings: 2,
        battingTeam: team2.name,
        bowlingTeam: team1.name,
        striker: last.striker,
        nonStriker: last.nonStriker,
        bowler: last.bowler,
        target,
        lastSeq: last.seq,
        firstInningsScore: {
          team: team1.name,
          shortName: team1.shortName,
          ...scorecard1,
        },
        inningsScores: [
          { innings: 1, team: team1.name, shortName: team1.shortName, ...scorecard1 },
          { innings: 2, team: team2.name, shortName: team2.shortName, ...scorecard2 },
        ],
        scorecard: scorecard2,
        result,
        winProbability,
        lastBall: toPublicBall(last),
      });
    }

    this._completedMatches = completed;
    return completed;
  }

  start() {
    if (this._running) {
      return;
    }
    this._running = true;

    if (this._useLock) {
      const renewEveryMs = Math.max(200, Math.floor(this._leaseMs / 3));
      this._leaseTimer = setInterval(async () => {
        if (!this._running || !this._hasLease) {
          return;
        }
        try {
          await this.acquireOrRenewLease();
        } catch (error) {
          this._logger.error(
            `Lease renewal failed for "${this.matchId}":`,
            error?.message || error
          );
        }
      }, renewEveryMs);
      if (typeof this._leaseTimer.unref === "function") {
        this._leaseTimer.unref();
      }
    }

    this._scheduleNext(this._hasLease ? this.intervalMs : this._standbyPollMs);
  }

  async stop() {
    this._running = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._leaseTimer) {
      clearInterval(this._leaseTimer);
      this._leaseTimer = null;
    }
    await this.releaseLease();
  }

  _scheduleNext(delayMs) {
    if (!this._running) {
      return;
    }
    this._timer = setTimeout(async () => {
      this._timer = null;
      if (!this._running) {
        return;
      }

      const startedAt = Date.now();
      let bowled = false;
      try {
        const result = await this._tickTimerBall();
        bowled = result !== null;
      } catch (error) {
        this._logger.error(
          `Simulator tick failed for match "${this.matchId}":`,
          error?.message || error
        );
      }

      if (!this._running) {
        return;
      }

      if (bowled) {
        const elapsed = Date.now() - startedAt;
        this._scheduleNext(Math.max(0, this.intervalMs - elapsed));
        return;
      }

      if (this._hasLease && this._lastBall?.timestamp) {
        const sinceLastMs = Date.now() - new Date(this._lastBall.timestamp).getTime();
        const remainingMs = Math.max(0, this.intervalMs - sinceLastMs);
        this._scheduleNext(remainingMs);
        return;
      }

      this._scheduleNext(this._standbyPollMs);
    }, delayMs);

    if (typeof this._timer.unref === "function") {
      this._timer.unref();
    }
  }

  _enqueue(task) {
    const run = this._queue.then(task, task);
    this._queue = run.catch(() => {});
    return run;
  }

  enqueueExclusive(task) {
    return this._enqueue(task);
  }

  async _tickTimerBall() {
    return this._enqueue(async () => {
      const wasStandby = !this._hasLease;
      const hasLease = await this.acquireOrRenewLease();
      if (!hasLease) {
        await this._syncFromDbIfBehindLocked({ emitNewBalls: true });
        return null;
      }

      // Just took over from a crashed/stopped owner: sync and check if it's time to bowl.
      if (wasStandby) {
        await this._syncFromDbIfBehindLocked({ emitNewBalls: true });
        if (this._lastBall?.timestamp) {
          const sinceLastMs = Date.now() - new Date(this._lastBall.timestamp).getTime();
          if (sinceLastMs < this.intervalMs) {
            return null;
          }
        }
      }

      return this._bowlOneBallLocked(null);
    });
  }

  async simulateNextBall(customDelivery = null, { requireLease = true } = {}) {
    return this._enqueue(async () => {
      if (requireLease) {
        const hasLease = await this.acquireOrRenewLease();
        if (!hasLease) {
          await this._syncFromDbIfBehindLocked({ emitNewBalls: true });
          throw new AppError(
            409,
            `Another server instance currently holds the simulator lease for "${this.matchId}".`
          );
        }
      }
      return this._bowlOneBallLocked(customDelivery);
    });
  }

  async _bowlOneBallLocked(customDelivery = null) {
    if (!this._state) {
      await this.init();
    } else {
      await this._syncFromDbIfBehindLocked({ emitNewBalls: true });
    }

    const activeState = this._state.inningsEnded
      ? advanceAfterInningsEnd(this._state, this.teams, this._rng)
      : this._state;

    const delivery = customDelivery ?? generateDelivery(activeState, this._rng);
    const { nextState, ballRecord } = applyDelivery(activeState, delivery, {
      rng: this._rng,
    });

    let savedDoc;
    const saveStartMs = Date.now();
    try {
      // Save first; only commit state and emit after persistence succeeds.
      savedDoc = await this._ballModel.create(ballRecord);
    } catch (error) {
      if (error?.code === 11000) {
        // Re-sync immediately so this instance never stays frozen behind DB.
        await this.init();
      }
      throw error;
    }
    const saveMs = Date.now() - saveStartMs;

    const publicBall = toPublicBall(savedDoc);

    if (nextState.inningsEnded && nextState.innings === 1) {
      const { battingTeam: team1 } = getTeamsForInnings(
        this.teams,
        nextState.matchNumber,
        1
      );
      this._firstInningsScore = {
        team: team1.name,
        shortName: team1.shortName,
        ...computeScorecard({
          runs: nextState.runs,
          wickets: nextState.wickets,
          legalBalls: nextState.legalBalls,
        }),
      };
    } else if (nextState.inningsEnded && nextState.innings === 2) {
      this._firstInningsScore = null;
    }

    this._state = nextState.inningsEnded
      ? advanceAfterInningsEnd(nextState, this.teams, this._rng)
      : nextState;
    this._lastBall = publicBall;
    this._lastEmittedSeq = Math.max(this._lastEmittedSeq, publicBall.seq);
    this._appendToCache(publicBall);

    const emitStartMs = Date.now();
    this.emit("ball", publicBall);
    const broadcastMs = Date.now() - emitStartMs;

    if (typeof this._logger?.info === "function") {
      this._logger.info(
        `[sim] match=${this.matchId} seq=${publicBall.seq} saveMs=${saveMs} broadcastMs=${broadcastMs}`
      );
    }

    if (publicBall.matchEnded) {
      await this.pruneOldMatches(publicBall.matchNumber);
      await this._refreshCompletedMatches();
      await this._upsertMatchDoc(this._state.matchNumber, { status: "live" });
    } else {
      await this.pruneOldMatches(publicBall.matchNumber);
    }

    return {
      ball: publicBall,
      match: this.getMatchSummary(),
    };
  }

  async pruneOldMatches(currentMatchNumber) {
    const minKeepMatch = currentMatchNumber - (this.maxRetainedMatches - 1);
    if (minKeepMatch <= 1) {
      return 0;
    }

    try {
      const filter = {
        matchId: this.matchId,
        matchNumber: {
          $lt: minKeepMatch,
          $ne: currentMatchNumber,
        },
      };
      const [result] = await Promise.all([
        this._ballModel.deleteMany(filter),
        this._matchModel ? this._matchModel.deleteMany(filter) : Promise.resolve(),
        InningsSummary ? InningsSummary.deleteMany(filter) : Promise.resolve(),
      ]);
      this._completedMatches = this._completedMatches.filter(
        (m) => m.matchNumber >= minKeepMatch
      );
      return result?.deletedCount ?? 0;
    } catch (error) {
      this._logger.error(
        `Retention cleanup failed for match "${this.matchId}":`,
        error?.message || error
      );
      return 0;
    }
  }

  getMatchSummary() {
    if (!this._state) {
      return null;
    }

    const teamsWithPlayers = this.teams.map((team) => ({
      name: team.name,
      shortName: team.shortName,
      players: [...(team.players || [])],
    }));

    const scorecard = computeScorecard({
      runs: this._state.runs,
      wickets: this._state.wickets,
      legalBalls: this._state.legalBalls,
      target: this._state.target,
    });

    const winProbability = computeWinProbability({
      teams: teamsWithPlayers,
      matchNumber: this._state.matchNumber,
      innings: this._state.innings,
      runs: this._state.runs,
      wickets: this._state.wickets,
      legalBalls: this._state.legalBalls,
      target: this._state.target,
      status: "live",
      innings1Runs:
        this._state.target !== null
          ? this._state.target - 1
          : this._firstInningsScore?.runs ?? null,
    });

    return {
      id: this.matchId,
      format: "T20",
      status: "live",
      teams: teamsWithPlayers,
      matchNumber: this._state.matchNumber,
      innings: this._state.innings,
      battingTeam: this._state.battingTeamName,
      bowlingTeam: this._state.bowlingTeamName,
      striker: this._state.striker,
      nonStriker: this._state.nonStriker,
      bowler: this._state.currentBowler,
      target: this._state.target,
      lastSeq: this._state.seq,
      firstInningsScore: this._state.innings === 2 ? this._firstInningsScore : null,
      scorecard,
      result: null,
      winProbability,
      lastBall: this._lastBall,
    };
  }

  listMatches() {
    const summary = this.getMatchSummary();
    if (!summary) {
      return [];
    }
    return [summary, ...this._completedMatches];
  }

  async listMatchesFresh() {
    const summary = await this.syncFromDbIfBehind();
    if (!summary) {
      return [];
    }
    return [summary, ...this._completedMatches];
  }

  async getReplay(matchId, requestedSince = 0) {
    const ref = this.parseMatchRef(matchId);
    if (!ref) {
      return null;
    }

    if (!ref.isLive) {
      const latestSeq = ref.summary.lastSeq ?? 0;
      const effectiveSince =
        requestedSince > latestSeq ? latestSeq : requestedSince;
      const balls =
        effectiveSince < latestSeq
          ? await this.getBallsSince(matchId, effectiveSince)
          : [];
      return { effectiveSince, balls, source: "db" };
    }

    if (this._cacheInitialized && this._recentCacheSize > 0) {
      if (this._recentBalls.length === 0) {
        if (requestedSince === 0) {
          return { effectiveSince: 0, balls: [], source: "cache" };
        }
      } else {
        const minCachedSeq = this._recentBalls[0].seq;
        const maxCachedSeq = this._recentBalls[this._recentBalls.length - 1].seq;

        if (requestedSince >= minCachedSeq - 1 && requestedSince <= maxCachedSeq) {
          return {
            effectiveSince: requestedSince,
            balls:
              requestedSince === maxCachedSeq
                ? []
                : this._recentBalls.filter((ball) => ball.seq > requestedSince),
            source: "cache",
          };
        }
      }
    }

    // Fall back to MongoDB when since is older than cache, beyond cache head, or cache uninitialized.
    if (requestedSince === 0) {
      const balls = await this.getBallsSince(matchId, 0);
      return { effectiveSince: 0, balls, source: "db" };
    }

    const dbLatestSeq = await this.getLatestSeq(this.matchId);
    const effectiveSince =
      requestedSince > dbLatestSeq ? dbLatestSeq : requestedSince;
    const balls =
      effectiveSince < dbLatestSeq
        ? await this.getBallsSince(matchId, effectiveSince)
        : [];
    return { effectiveSince, balls, source: "db" };
  }

  async getBallsSince(matchId, since = 0) {
    const ref = this.parseMatchRef(matchId);
    if (!ref) {
      return null;
    }

    const query = {
      matchId: ref.matchId,
      seq: { $gt: since },
    };
    if (!ref.isLive) {
      query.matchNumber = ref.matchNumber;
    }

    const docs = await this._ballModel
      .find(query)
      .sort({ seq: 1 })
      .lean();

    return docs.map(toPublicBall);
  }
}
