import mongoose from "mongoose";

const inningsSummarySchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true,
      index: true,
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
    battingTeam: {
      type: String,
      required: true,
    },
    bowlingTeam: {
      type: String,
      required: true,
    },
    endReason: {
      type: String,
      required: true,
      enum: ["all_out", "overs_completed", "target_reached"],
    },
    scorecard: {
      runs: { type: Number, required: true },
      wickets: { type: Number, required: true },
      legalBalls: { type: Number, required: true },
      overs: { type: String, required: true },
      runRate: { type: Number, required: true },
      target: { type: Number, default: null },
    },
    headline: {
      type: String,
      required: true,
    },
    highlights: {
      type: [String],
      required: true,
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length === 3,
        message: "Innings summary must contain exactly 3 highlights",
      },
    },
    source: {
      type: String,
      required: true,
      enum: ["ai", "template"],
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { versionKey: false }
);

inningsSummarySchema.index(
  { matchId: 1, matchNumber: 1, innings: 1 },
  { unique: true }
);

export const InningsSummary =
  mongoose.models.InningsSummary ||
  mongoose.model("InningsSummary", inningsSummarySchema);

export function toPublicSummary(doc) {
  const obj = doc?.toObject ? doc.toObject() : doc;
  return {
    type: "summary",
    id: obj._id.toString(),
    matchId: obj.matchId,
    matchNumber: obj.matchNumber,
    innings: obj.innings,
    battingTeam: obj.battingTeam,
    bowlingTeam: obj.bowlingTeam,
    endReason: obj.endReason,
    scorecard: obj.scorecard,
    headline: obj.headline,
    highlights: Array.isArray(obj.highlights) ? obj.highlights : [],
    source: obj.source,
    createdAt:
      obj.createdAt instanceof Date ? obj.createdAt.toISOString() : obj.createdAt,
  };
}
