import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { ChatMessage, toPublicChatMessage } from "../models/ChatMessage.js";
import { ChatRateLimit } from "../models/ChatRateLimit.js";
import { AppError } from "../utils/AppError.js";
import { moderateChatMessage } from "./moderation.js";

export const DEFAULT_RATE_LIMIT_MAX = 5;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 10_000;
export const DEFAULT_RECENT_CHAT_LIMIT = 50;

export class ChatService extends EventEmitter {
  constructor({
    simulator,
    chatModel = ChatMessage,
    rateLimitModel = ChatRateLimit,
    moderateFn = null,
    rateLimitMax = DEFAULT_RATE_LIMIT_MAX,
    rateLimitWindowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
    recentLimit = DEFAULT_RECENT_CHAT_LIMIT,
    logger = console,
  }) {
    super();
    this._simulator = simulator;
    this._chatModel = chatModel;
    this._rateLimitModel = rateLimitModel;
    this._moderateFn = moderateFn;
    this._rateLimitMax = rateLimitMax;
    this._rateLimitWindowMs = rateLimitWindowMs;
    this._recentLimit = recentLimit;
    this._logger = logger;
  }

  async consumeRateLimit(userId) {
    const key = `chat:${userId.toString()}`;
    const now = new Date();
    const cutoff = new Date(now.getTime() - this._rateLimitWindowMs);
    const requestToken = crypto.randomUUID();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const doc = await this._rateLimitModel.findOneAndUpdate(
          { key },
          [
            {
              $set: {
                _recent: {
                  $filter: {
                    input: { $ifNull: ["$timestamps", []] },
                    as: "ts",
                    cond: { $gt: ["$$ts", cutoff] },
                  },
                },
              },
            },
            {
              $set: {
                timestamps: {
                  $cond: [
                    { $lt: [{ $size: "$_recent" }, this._rateLimitMax] },
                    { $concatArrays: ["$_recent", [now]] },
                    "$_recent",
                  ],
                },
                lastGrantedToken: {
                  $cond: [
                    { $lt: [{ $size: "$_recent" }, this._rateLimitMax] },
                    requestToken,
                    "$lastGrantedToken",
                  ],
                },
              },
            },
            {
              $unset: "_recent",
            },
          ],
          {
            upsert: true,
            returnDocument: "after",
            updatePipeline: true,
          }
        );

        if (doc?.lastGrantedToken !== requestToken) {
          throw new AppError(
            429,
            `Rate limit exceeded: max ${this._rateLimitMax} messages every ${Math.round(
              this._rateLimitWindowMs / 1000
            )} seconds`
          );
        }
        return true;
      } catch (error) {
        // Retry once if two simultaneous requests raced to create the initial doc.
        if (error?.code === 11000 && attempt === 0) {
          continue;
        }
        throw error;
      }
    }

    return true;
  }

  async postMessage({ matchId, user, text }) {
    if (!this._simulator || !this._simulator.hasMatch(matchId)) {
      throw new AppError(404, "Match not found");
    }

    await this.consumeRateLimit(user._id);

    const moderation = this._moderateFn
      ? await this._moderateFn(text)
      : await moderateChatMessage(text, { logger: this._logger });

    if (!moderation.allowed) {
      throw new AppError(
        422,
        moderation.reason || "Message blocked due to abusive content"
      );
    }

    const summary = this._simulator.getMatchSummary();
    const matchNumber = summary?.matchNumber ?? 1;

    const saved = await this._chatModel.create({
      matchId,
      matchNumber,
      userId: user._id,
      name: user.name,
      text,
      createdAt: new Date(),
    });

    const publicMessage = toPublicChatMessage(saved);
    this.emit("chat", publicMessage);

    return publicMessage;
  }

  async getRecentMessages(matchId, limit = this._recentLimit) {
    if (!this._simulator || !this._simulator.hasMatch(matchId)) {
      return null;
    }

    const docs = await this._chatModel
      .find({ matchId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    return docs.reverse().map(toPublicChatMessage);
  }
}
