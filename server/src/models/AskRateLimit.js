import mongoose from "mongoose";

const askRateLimitSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    timestamps: {
      type: [Date],
      default: [],
    },
    lastGrantedToken: {
      type: String,
      default: null,
    },
  },
  { versionKey: false }
);

export const AskRateLimit =
  mongoose.models.AskRateLimit || mongoose.model("AskRateLimit", askRateLimitSchema);
