import mongoose from "mongoose";

const predictionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    matchId: {
      type: String,
      required: true,
      trim: true,
    },
    matchNumber: {
      type: Number,
      required: true,
      min: 1,
    },
    innings: {
      type: Number,
      enum: [1, 2],
      required: true,
    },
    over: {
      type: Number,
      required: true,
      min: 1,
      max: 20,
    },
    bucket: {
      type: String,
      enum: ["0-5", "6-10", "11+"],
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "scored", "void"],
      default: "pending",
      required: true,
    },
    points: {
      type: Number,
      default: 0,
      required: true,
    },
    actualRuns: {
      type: Number,
      default: null,
    },
    scoredAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

predictionSchema.index(
  { userId: 1, matchId: 1, matchNumber: 1, innings: 1, over: 1 },
  { unique: true }
);
predictionSchema.index({ matchId: 1, status: 1, matchNumber: 1, innings: 1, over: 1 });
predictionSchema.index({ matchId: 1, userId: 1, points: -1 });

export function toPublicPrediction(prediction) {
  return {
    id: prediction._id.toString(),
    userId: prediction.userId.toString(),
    matchId: prediction.matchId,
    matchNumber: prediction.matchNumber,
    innings: prediction.innings,
    over: prediction.over,
    bucket: prediction.bucket,
    status: prediction.status,
    points: prediction.points,
    actualRuns: prediction.actualRuns ?? null,
    scoredAt:
      prediction.scoredAt instanceof Date
        ? prediction.scoredAt.toISOString()
        : prediction.scoredAt ?? null,
    createdAt:
      prediction.createdAt instanceof Date
        ? prediction.createdAt.toISOString()
        : prediction.createdAt,
  };
}

predictionSchema.methods.toJSON = function toJSON() {
  return toPublicPrediction(this);
};

export const Prediction =
  mongoose.models.Prediction || mongoose.model("Prediction", predictionSchema);
