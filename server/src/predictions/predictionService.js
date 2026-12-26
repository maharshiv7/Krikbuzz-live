import { EventEmitter } from "node:events";
import { Ball } from "../models/Ball.js";
import { Prediction, toPublicPrediction } from "../models/Prediction.js";
import { BALLS_PER_OVER } from "../simulator/cricketRules.js";
import { AppError } from "../utils/AppError.js";
import { getOpenPredictionTarget, scorePrediction } from "./predictionRules.js";

export class PredictionService extends EventEmitter {
  constructor({
    simulator,
    predictionModel = Prediction,
    ballModel = Ball,
    logger = console,
  }) {
    super();
    this._simulator = simulator;
    this._predictionModel = predictionModel;
    this._ballModel = ballModel;
    this._logger = logger;

    this._scoringQueue = Promise.resolve();
    this._attached = false;
    this._onBallHandler = (ball) => {
      this.onBall(ball);
    };
  }

  attach() {
    if (this._attached || !this._simulator) {
      return;
    }
    this._attached = true;
    this._simulator.on("ball", this._onBallHandler);
  }

  detach() {
    if (!this._attached || !this._simulator) {
      return;
    }
    this._attached = false;
    this._simulator.off("ball", this._onBallHandler);
  }

  async flush() {
    await this._scoringQueue;
  }

  _enqueueScoring(task) {
    const run = this._scoringQueue.then(task, task);
    this._scoringQueue = run.catch((error) => {
      this._logger.error("Prediction scoring task failed:", error?.message || error);
    });
    return run;
  }

  async placePrediction({ userId, matchId, innings, over, bucket }) {
    const ref = this._simulator?.parseMatchRef
      ? this._simulator.parseMatchRef(matchId)
      : this._simulator?.hasMatch(matchId)
        ? { isLive: true, matchId }
        : null;

    if (!ref) {
      throw new AppError(404, "Match not found");
    }

    if (!ref.isLive) {
      throw new AppError(409, "Completed matches do not accept predictions");
    }

    // Serialize with the simulator's ball queue so a ball and a prediction
    // arriving together cannot race past the over lock.
    return this._simulator.enqueueExclusive(async () => {
      const summary = await this._simulator._syncFromDbIfBehindLocked({
        emitNewBalls: true,
      });

      const openTarget = getOpenPredictionTarget(summary);
      if (
        !openTarget ||
        openTarget.innings !== innings ||
        openTarget.over !== over
      ) {
        throw new AppError(
          409,
          `Over ${over} of innings ${innings} is locked or not open for prediction`
        );
      }

      const alreadyBowled = await this._ballModel.exists({
        matchId,
        matchNumber: openTarget.matchNumber,
        innings,
        over,
      });
      if (alreadyBowled) {
        throw new AppError(
          409,
          `Over ${over} of innings ${innings} has already started`
        );
      }

      try {
        const doc = await this._predictionModel.create({
          userId,
          matchId,
          matchNumber: openTarget.matchNumber,
          innings,
          over,
          bucket,
          status: "pending",
          points: 0,
        });
        return toPublicPrediction(doc);
      } catch (error) {
        if (error?.code === 11000) {
          throw new AppError(
            409,
            "You have already predicted this over"
          );
        }
        throw error;
      }
    });
  }

  onBall(ball) {
    const completedOver = ball.isLegal && ball.ballInOver === BALLS_PER_OVER;
    if (!completedOver && !ball.inningsEnded) {
      return;
    }

    // Schedule asynchronously so scoring never delays the ball feed, while
    // still tracking the task in _scoringQueue so flush() awaits it.
    this._enqueueScoring(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      let changed = false;

      if (completedOver) {
        const scored = await this.scoreOver({
          matchId: ball.matchId,
          matchNumber: ball.matchNumber,
          innings: ball.innings,
          over: ball.over,
        });
        changed = scored > 0 || changed;
      } else if (ball.inningsEnded) {
        const voidedCurrent = await this.voidOver({
          matchId: ball.matchId,
          matchNumber: ball.matchNumber,
          innings: ball.innings,
          over: ball.over,
        });
        changed = voidedCurrent > 0 || changed;
      }

      if (ball.inningsEnded) {
        const voidedLater = await this.voidRemainingOvers({
          matchId: ball.matchId,
          matchNumber: ball.matchNumber,
          innings: ball.innings,
          afterOver: ball.over,
        });
        changed = voidedLater > 0 || changed;
      }

      if (changed) {
        await this.emitLeaderboardUpdate(ball.matchId);
      }
    });
  }

  async scoreOver({ matchId, matchNumber, innings, over }) {
    const pending = await this._predictionModel
      .find({
        matchId,
        matchNumber,
        innings,
        over,
        status: "pending",
      })
      .select("_id bucket")
      .lean();

    if (pending.length === 0) {
      return 0;
    }

    const overBalls = await this._ballModel
      .find({ matchId, matchNumber, innings, over })
      .select("batterRuns extras")
      .lean();

    const actualRuns = overBalls.reduce(
      (sum, b) => sum + (b.batterRuns || 0) + (b.extras || 0),
      0
    );
    const now = new Date();

    const ops = pending.map((pred) => ({
      updateOne: {
        filter: { _id: pred._id, status: "pending" },
        update: {
          $set: {
            status: "scored",
            points: scorePrediction(pred.bucket, actualRuns),
            actualRuns,
            scoredAt: now,
          },
        },
      },
    }));

    const result = await this._predictionModel.bulkWrite(ops);
    return result?.modifiedCount ?? 0;
  }

  async voidOver({ matchId, matchNumber, innings, over }) {
    const result = await this._predictionModel.updateMany(
      {
        matchId,
        matchNumber,
        innings,
        over,
        status: "pending",
      },
      {
        $set: {
          status: "void",
          points: 0,
          scoredAt: new Date(),
        },
      }
    );
    return result?.modifiedCount ?? 0;
  }

  async voidRemainingOvers({ matchId, matchNumber, innings, afterOver }) {
    const result = await this._predictionModel.updateMany(
      {
        matchId,
        matchNumber,
        innings,
        over: { $gt: afterOver },
        status: "pending",
      },
      {
        $set: {
          status: "void",
          points: 0,
          scoredAt: new Date(),
        },
      }
    );
    return result?.modifiedCount ?? 0;
  }

  async recoverUnscoredOvers(matchId = this._simulator?.matchId) {
    if (!matchId) {
      return 0;
    }

    const pendingTargets = await this._predictionModel.aggregate([
      { $match: { matchId, status: "pending" } },
      {
        $group: {
          _id: {
            matchNumber: "$matchNumber",
            innings: "$innings",
            over: "$over",
          },
        },
      },
      {
        $sort: {
          "_id.matchNumber": 1,
          "_id.innings": 1,
          "_id.over": 1,
        },
      },
    ]);

    let totalModified = 0;

    for (const entry of pendingTargets) {
      const { matchNumber, innings, over } = entry._id;
      const legalBallCount = await this._ballModel.countDocuments({
        matchId,
        matchNumber,
        innings,
        over,
        isLegal: true,
      });

      if (legalBallCount >= BALLS_PER_OVER) {
        totalModified += await this.scoreOver({
          matchId,
          matchNumber,
          innings,
          over,
        });
        continue;
      }

      const endedInnings = await this._ballModel.exists({
        matchId,
        matchNumber,
        innings,
        inningsEnded: true,
      });

      if (endedInnings) {
        totalModified += await this.voidOver({
          matchId,
          matchNumber,
          innings,
          over,
        });
      }
    }

    if (totalModified > 0) {
      await this.emitLeaderboardUpdate(matchId);
    }

    return totalModified;
  }

  async getLeaderboard(matchId) {
    const ref = this._simulator?.parseMatchRef
      ? this._simulator.parseMatchRef(matchId)
      : this._simulator?.hasMatch(matchId)
        ? { isLive: true, matchId }
        : null;

    if (!ref) {
      return null;
    }

    const matchStage = {
      matchId: ref.matchId,
      status: { $in: ["scored", "void"] },
    };
    if (!ref.isLive && ref.matchNumber) {
      matchStage.matchNumber = ref.matchNumber;
    }

    const rows = await this._predictionModel.aggregate([
      {
        $match: matchStage,
      },
      {
        $group: {
          _id: "$userId",
          points: { $sum: "$points" },
          scoredCount: {
            $sum: { $cond: [{ $eq: ["$status", "scored"] }, 1, 0] },
          },
          exactHits: {
            $sum: { $cond: [{ $eq: ["$points", 10] }, 1, 0] },
          },
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "_id",
          foreignField: "_id",
          as: "user",
        },
      },
      {
        $unwind: {
          path: "$user",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $project: {
          _id: 0,
          userId: { $toString: "$_id" },
          name: { $ifNull: ["$user.name", "Fan"] },
          points: 1,
          scoredCount: 1,
          exactHits: 1,
        },
      },
      {
        $sort: {
          points: -1,
          exactHits: -1,
          name: 1,
          userId: 1,
        },
      },
    ]);

    return rows.map((row, index) => ({
      rank: index + 1,
      userId: row.userId,
      name: row.name,
      points: row.points,
      scoredCount: row.scoredCount,
      exactHits: row.exactHits,
    }));
  }

  async emitLeaderboardUpdate(matchId) {
    try {
      const leaderboard = await this.getLeaderboard(matchId);
      if (leaderboard !== null) {
        this.emit("leaderboard", {
          type: "leaderboard",
          matchId,
          leaderboard,
        });
      }
    } catch (error) {
      this._logger.error(
        `Failed to emit leaderboard update for "${matchId}":`,
        error?.message || error
      );
    }
  }
}
