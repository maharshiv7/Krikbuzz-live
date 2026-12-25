import mongoose from "mongoose";

const chatRateLimitSchema = new mongoose.Schema(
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

export const ChatRateLimit =
  mongoose.models.ChatRateLimit ||
  mongoose.model("ChatRateLimit", chatRateLimitSchema);
