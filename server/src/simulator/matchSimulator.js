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

export const DEFAULT_BALL_INTERVAL_MS = 2500;
export const DEFAULT_MAX_RETAINED_MATCHES = 3;
export const DEFAULT_LEASE_MS = 2200;
export const DEFAULT_STANDBY_POLL_MS = 350;
export const DEFAULT_RECENT_CACHE_SIZE = 200;

function summarizeInningsBalls(balls) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  for (const ball of balls) {
    runs += Number(ball.batterRuns || 0) + Number(ball.extras || 0);
    if (ball.wicket) {
      wickets += 1;
    }
    if (ball.isLegal) {
      legalBalls += 1;
    }
  }
  return { runs, wickets, legalBalls };
}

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
    redisBus = null,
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
    this._redisBus = redisBus;
    this._rng = rng;
    this._logger = logger;

    this._state = null;
    this._lastBall = null;
    this._firstInningsScore = null;
    this._lastEmittedSeq = 0;
    this._recentBalls = [];
    this._cacheInitialized = false;
    this._timer = null;
    this._leaseTimer = null;
    this._hasLease = false;
    this._running = false;
    this._queue = Promise.resolve();

    this._onRemoteBall = (ball) => {
      void this.handleRemoteBall(ball);
    };
    this._onRedisReconnected = () => {
      void this.syncFromDbIfBehind({ emitNewBalls: true });
    };
    if (this._redisBus) {
      this._redisBus.on("ball", this._onRemoteBall);
      this._redisBus.on("reconnected", this._onRedisReconnected);
    }
  }

  parseMatchRef(id) {
    if (!id || typeof id !== "string") {
      return null;
    }
    if (id === this.matchId) {
      return { isLive: true, matchId: this.matchId, matchNumber: null };
    }
    return null;
  }

  hasMatch(matchId) {
    return matchId === this.matchId;
  }

  getMatchById(matchId) {
    return matchId === this.matchId ? this.getMatchSummary() : null;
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
    if (this._redisBus) {
      this._redisBus.off("ball", this._onRemoteBall);
      this._redisBus.off("reconnected", this._onRedisReconnected);
    }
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

      const nextStandbyDelay = this._redisBus?.isConnected?.()
        ? Math.max(this._standbyPollMs, 1500)
        : this._standbyPollMs;
      this._scheduleNext(nextStandbyDelay);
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
    const wasStandby = !this._hasLease;
    const hasLease = await this.acquireOrRenewLease();
    if (!hasLease) {
      // Check latest seq outside the queue so standby Redis deliveries never wait on DB polling.
      const dbLatestSeq = await this.getLatestSeq(this.matchId);
      if (dbLatestSeq > this._lastEmittedSeq) {
        await this.syncFromDbIfBehind({ emitNewBalls: true });
      }
      return null;
    }

    return this._enqueue(async () => {
      if (!this._hasLease) {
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

    this._commitAppliedBall(nextState, publicBall);

    const emitStartMs = Date.now();
    this.emit("ball", publicBall);
    const broadcastMs = Date.now() - emitStartMs;

    if (this._redisBus) {
      void this._redisBus.publish("ball", publicBall);
    }

    if (typeof this._logger?.info === "function") {
      this._logger.info(
        `[sim] match=${this.matchId} seq=${publicBall.seq} saveMs=${saveMs} broadcastMs=${broadcastMs}`
      );
    }

    if (publicBall.matchEnded) {
      await this.pruneOldMatches(publicBall.matchNumber);
      await this._upsertMatchDoc(this._state.matchNumber, { status: "live" });
    } else {
      await this.pruneOldMatches(publicBall.matchNumber);
    }

    return {
      ball: publicBall,
      match: this.getMatchSummary(),
    };
  }

  _commitAppliedBall(nextState, publicBall) {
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
  }

  async handleRemoteBall(ball) {
    return this._enqueue(async () => {
      if (!ball || ball.matchId !== this.matchId || typeof ball.seq !== "number") {
        return null;
      }

      if (!this._state) {
        await this.init({ updateEmittedSeq: false });
      }

      if (ball.seq <= this._lastEmittedSeq) {
        return null;
      }

      // Pub/sub gap detected: fetch all missed balls in seq order from MongoDB.
      if (ball.seq > this._lastEmittedSeq + 1) {
        return this._syncFromDbIfBehindLocked({ emitNewBalls: true });
      }

      const canApplyDirectly =
        this._state &&
        !this._state.inningsEnded &&
        ball.matchNumber === this._state.matchNumber &&
        ball.innings === this._state.innings &&
        this._state.seq === ball.seq - 1;

      if (!canApplyDirectly) {
        return this._syncFromDbIfBehindLocked({ emitNewBalls: true });
      }

      const result = applyDelivery(
        this._state,
        {
          batterRuns: ball.batterRuns ?? 0,
          extras: ball.extras ?? 0,
          extraType: ball.extraType ?? null,
          wicket: ball.wicket ?? null,
          bowler: ball.bowler,
          timestamp: ball.timestamp,
        },
        { rng: this._rng }
      );

      this._commitAppliedBall(result.nextState, ball);
      this.emit("ball", ball);

      return ball;
    });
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
    return summary ? [summary] : [];
  }

  async listMatchesFresh() {
    const summary = await this.syncFromDbIfBehind();
    return summary ? [summary] : [];
  }

  async getReplay(matchId, requestedSince = 0) {
    if (matchId !== this.matchId) {
      return null;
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
    if (matchId !== this.matchId) {
      return null;
    }

    const query = {
      matchId: this.matchId,
      seq: { $gt: since },
    };

    const docs = await this._ballModel
      .find(query)
      .sort({ seq: 1 })
      .lean();

    return docs.map(toPublicBall);
  }
}
