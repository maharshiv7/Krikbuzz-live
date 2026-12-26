import mongoose from "mongoose";

const aiQuotaUsageSchema = new mongoose.Schema(
  {
    dateKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    total: {
      type: Number,
      default: 0,
      min: 0,
    },
    moderation: {
      type: Number,
      default: 0,
      min: 0,
    },
    ask: {
      type: Number,
      default: 0,
      min: 0,
    },
    commentary: {
      type: Number,
      default: 0,
      min: 0,
    },
    summary: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { versionKey: false }
);

export const AiQuotaUsage =
  mongoose.models.AiQuotaUsage || mongoose.model("AiQuotaUsage", aiQuotaUsageSchema);
