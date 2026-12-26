import mongoose from "mongoose";

const pushRateLimitSchema = new mongoose.Schema(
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
  {
    versionKey: false,
  }
);

export const PushRateLimit =
  mongoose.models.PushRateLimit ||
  mongoose.model("PushRateLimit", pushRateLimitSchema);
