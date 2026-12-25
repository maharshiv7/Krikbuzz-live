import { EventEmitter } from "node:events";
import { Ball, toPublicBall } from "../models/Ball.js";
import {
  advanceAfterInningsEnd,
  applyDelivery,
  buildStateFromBalls,
  computeScorecard,
  createInitialMatchState,
  generateDelivery,
} from "./cricketRules.js";
import { DEMO_MATCH_ID, DEMO_TEAMS } from "./teams.js";

export const DEFAULT_BALL_INTERVAL_MS = 2500;
export const DEFAULT_MAX_RETAINED_MATCHES = 3;

export class MatchSimulator extends EventEmitter {
  constructor({
    matchId = DEMO_MATCH_ID,
    teams = DEMO_TEAMS,
    ballModel = Ball,
    intervalMs = DEFAULT_BALL_INTERVAL_MS,
    maxRetainedMatches = DEFAULT_MAX_RETAINED_MATCHES,
    rng = Math.random,
    logger = console,
  } = {}) {
    super();
    this.matchId = matchId;
    this.teams = teams;
    this._ballModel = ballModel;
    this.intervalMs = intervalMs;
    this.maxRetainedMatches = maxRetainedMatches;
    this._rng = rng;
    this._logger = logger;

    this._state = null;
    this._lastBall = null;
    this._timer = null;
    this._running = false;
    this._queue = Promise.resolve();
  }

  hasMatch(matchId) {
    return matchId === this.matchId;
  }

  async init() {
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
    if (latest.innings === 2) {
      const prevBalls = await this._ballModel
        .find({
          matchId: this.matchId,
          matchNumber: latest.matchNumber,
          innings: 1,
        })
        .select("batterRuns extras")
        .lean();
      previousInningsRuns = prevBalls.reduce(
        (sum, ball) => sum + (ball.batterRuns || 0) + (ball.extras || 0),
        0
      );
    }

    const rebuilt = buildStateFromBalls({
      matchId: this.matchId,
      teams: this.teams,
      inningsBalls,
      previousInningsRuns,
      rng: this._rng,
    });

    this._state = rebuilt.inningsEnded
      ? advanceAfterInningsEnd(rebuilt, this.teams, this._rng)
      : rebuilt;
    this._lastBall = toPublicBall(latest);

    return this.getMatchSummary();
  }

  start() {
    if (this._running) {
      return;
    }
    this._running = true;
    this._scheduleNext(this.intervalMs);
  }

  stop() {
    this._running = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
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
      try {
        await this.simulateNextBall();
      } catch (error) {
        this._logger.error(
          `Simulator tick failed for match "${this.matchId}":`,
          error?.message || error
        );
      }

      const elapsed = Date.now() - startedAt;
      const nextDelay = Math.max(0, this.intervalMs - elapsed);
      this._scheduleNext(nextDelay);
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

  async simulateNextBall(customDelivery = null) {
    return this._enqueue(async () => {
      if (!this._state) {
        await this.init();
      }

      const activeState = this._state.inningsEnded
        ? advanceAfterInningsEnd(this._state, this.teams, this._rng)
        : this._state;

      const delivery = customDelivery ?? generateDelivery(activeState, this._rng);
      const { nextState, ballRecord } = applyDelivery(activeState, delivery, {
        rng: this._rng,
      });

      // Save first; only commit state and emit after persistence succeeds.
      const savedDoc = await this._ballModel.create(ballRecord);
      const publicBall = toPublicBall(savedDoc);

      this._state = nextState.inningsEnded
        ? advanceAfterInningsEnd(nextState, this.teams, this._rng)
        : nextState;
      this._lastBall = publicBall;

      this.emit("ball", publicBall);

      await this.pruneOldMatches(publicBall.matchNumber);

      return {
        ball: publicBall,
        match: this.getMatchSummary(),
      };
    });
  }

  async pruneOldMatches(currentMatchNumber) {
    const minKeepMatch = currentMatchNumber - (this.maxRetainedMatches - 1);
    if (minKeepMatch <= 1) {
      return 0;
    }

    try {
      const result = await this._ballModel.deleteMany({
        matchId: this.matchId,
        matchNumber: {
          $lt: minKeepMatch,
          $ne: currentMatchNumber,
        },
      });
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

    return {
      id: this.matchId,
      format: "T20",
      status: "live",
      teams: this.teams.map((team) => ({
        name: team.name,
        shortName: team.shortName,
      })),
      matchNumber: this._state.matchNumber,
      innings: this._state.innings,
      battingTeam: this._state.battingTeamName,
      bowlingTeam: this._state.bowlingTeamName,
      striker: this._state.striker,
      nonStriker: this._state.nonStriker,
      bowler: this._state.currentBowler,
      target: this._state.target,
      lastSeq: this._state.seq,
      scorecard: computeScorecard({
        runs: this._state.runs,
        wickets: this._state.wickets,
        legalBalls: this._state.legalBalls,
        target: this._state.target,
      }),
      lastBall: this._lastBall,
    };
  }

  listMatches() {
    const summary = this.getMatchSummary();
    return summary ? [summary] : [];
  }

  async getBallsSince(matchId, since = 0) {
    if (!this.hasMatch(matchId)) {
      return null;
    }

    const docs = await this._ballModel
      .find({
        matchId,
        seq: { $gt: since },
      })
      .sort({ seq: 1 })
      .lean();

    return docs.map(toPublicBall);
  }
}
