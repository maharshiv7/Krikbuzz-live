import mongoose from "mongoose";

const teamSquadSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    shortName: {
      type: String,
      required: true,
      trim: true,
    },
    players: {
      type: [String],
      required: true,
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length === 11,
        message: "Playing XI must contain exactly 11 players",
      },
    },
  },
  { _id: false }
);

const matchSchema = new mongoose.Schema(
  {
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
    format: {
      type: String,
      default: "T20",
    },
    status: {
      type: String,
      enum: ["live", "completed"],
      default: "live",
    },
    teams: {
      type: [teamSquadSchema],
      required: true,
    },
    resultText: {
      type: String,
      default: null,
    },
    winner: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

matchSchema.index({ matchId: 1, matchNumber: 1 }, { unique: true });

export const Match = mongoose.models.Match || mongoose.model("Match", matchSchema);
