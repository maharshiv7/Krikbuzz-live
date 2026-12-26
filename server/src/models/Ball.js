import mongoose from "mongoose";

const wicketSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: ["bowled", "caught", "lbw", "runout", "stumped"],
      required: true,
    },
    playerOut: {
      type: String,
      required: true,
      trim: true,
    },
  },
  { _id: false }
);

const ballSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["ball"],
      default: "ball",
      required: true,
    },
    matchId: {
      type: String,
      required: true,
      trim: true,
    },
    seq: {
      type: Number,
      required: true,
      min: 1,
    },
    matchNumber: {
      type: Number,
      required: true,
      min: 1,
    },
    innings: {
      type: Number,
      required: true,
      enum: [1, 2],
    },
    over: {
      type: Number,
      required: true,
      min: 1,
      max: 20,
    },
    ballInOver: {
      type: Number,
      required: true,
      min: 1,
      max: 6,
    },
    isLegal: {
      type: Boolean,
      required: true,
    },
    striker: {
      type: String,
      required: true,
      trim: true,
    },
    nonStriker: {
      type: String,
      required: true,
      trim: true,
    },
    bowler: {
      type: String,
      required: true,
      trim: true,
    },
    batterRuns: {
      type: Number,
      required: true,
      min: 0,
    },
    extras: {
      type: Number,
      required: true,
      min: 0,
    },
    extraType: {
      type: String,
      enum: ["wide", "noball", "bye", "legbye", null],
      default: null,
    },
    wicket: {
      type: wicketSchema,
      default: null,
    },
    inningsEnded: {
      type: Boolean,
      default: false,
      required: true,
    },
    inningsEndReason: {
      type: String,
      enum: ["all_out", "overs_completed", "target_reached", null],
      default: null,
    },
    matchEnded: {
      type: Boolean,
      default: false,
      required: true,
    },
    commentary: {
      type: String,
      default: null,
      trim: true,
    },
    commentarySource: {
      type: String,
      enum: ["ai", "template", null],
      default: null,
    },
    wicketPushSent: {
      type: Boolean,
      default: false,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      required: true,
    },
  },
  {
    versionKey: false,
  }
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, matchNumber: 1, seq: 1 });
ballSchema.index({ matchId: 1, matchNumber: 1, innings: 1, seq: 1 });

export function toPublicBall(ball) {
  return {
    type: ball.type,
    matchId: ball.matchId,
    seq: ball.seq,
    matchNumber: ball.matchNumber,
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ballInOver,
    isLegal: ball.isLegal,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    batterRuns: ball.batterRuns,
    extras: ball.extras,
    extraType: ball.extraType ?? null,
    wicket: ball.wicket
      ? {
          kind: ball.wicket.kind,
          playerOut: ball.wicket.playerOut,
        }
      : null,
    inningsEnded: Boolean(ball.inningsEnded),
    inningsEndReason: ball.inningsEndReason ?? null,
    matchEnded: Boolean(ball.matchEnded),
    commentary: ball.commentary ?? null,
    commentarySource: ball.commentarySource ?? null,
    timestamp: ball.timestamp instanceof Date ? ball.timestamp.toISOString() : ball.timestamp,
  };
}

ballSchema.methods.toJSON = function toJSON() {
  return toPublicBall(this);
};

export const Ball = mongoose.models.Ball || mongoose.model("Ball", ballSchema);
