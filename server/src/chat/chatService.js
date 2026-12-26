import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { ChatMessage, toPublicChatMessage } from "../models/ChatMessage.js";
import { ChatRateLimit } from "../models/ChatRateLimit.js";
import { AppError } from "../utils/AppError.js";
import { checkWordList, moderateChatMessage } from "./moderation.js";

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
    onTiming = null,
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
    this._onTiming = onTiming;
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
    const totalStart = performance.now();
    const ref = this._simulator?.parseMatchRef
      ? this._simulator.parseMatchRef(matchId)
      : this._simulator?.hasMatch(matchId)
        ? { isLive: true, matchId }
        : null;
    if (!ref) {
      throw new AppError(404, "Match not found");
    }

    const rateStart = performance.now();
    await this.consumeRateLimit(user._id);
    const rateLimitMs = +(performance.now() - rateStart).toFixed(2);

    let wordListMs = 0;
    let llmMs = 0;
    let moderation;

    if (this._moderateFn) {
      const wlStart = performance.now();
      const wlResult = checkWordList(text);
      wordListMs = +(performance.now() - wlStart).toFixed(2);
      if (wlResult.blocked) {
        moderation = { allowed: false, source: "wordlist", reason: wlResult.reason };
      } else {
        const llmStart = performance.now();
        moderation = await this._moderateFn(text);
        llmMs = +(performance.now() - llmStart).toFixed(2);
      }
    } else {
      moderation = await moderateChatMessage(text, {
        logger: this._logger,
        onTiming: (t) => {
          wordListMs = t.wordListMs;
          llmMs = t.llmMs;
        },
      });
    }

    if (!moderation.allowed) {
      const totalMs = +(performance.now() - totalStart).toFixed(2);
      const timing = {
        matchId,
        status: "blocked",
        source: moderation.source || "unknown",
        rateLimitMs,
        wordListMs,
        llmMs,
        dbSaveMs: 0,
        broadcastMs: 0,
        totalMs,
      };
      this._onTiming?.(timing);
      this._logger?.info?.(
        `[chat] match=${matchId} status=blocked source=${timing.source} rateLimitMs=${rateLimitMs} wordListMs=${wordListMs} llmMs=${llmMs} dbSaveMs=0 broadcastMs=0 totalMs=${totalMs}`
      );
      throw new AppError(
        422,
        moderation.reason || "Message blocked due to abusive content"
      );
    }

    const summary = ref.isLive ? this._simulator.getMatchSummary() : ref.summary;
    const matchNumber = ref.isLive ? summary?.matchNumber ?? 1 : ref.matchNumber;

    const saveStart = performance.now();
    const saved = await this._chatModel.create({
      matchId: ref.matchId,
      matchNumber,
      userId: user._id,
      name: user.name,
      text,
      createdAt: new Date(),
    });
    const dbSaveMs = +(performance.now() - saveStart).toFixed(2);

    const publicMessage = toPublicChatMessage(saved);
    const broadcastStart = performance.now();
    this.emit("chat", { ...publicMessage, matchId });
    const broadcastMs = +(performance.now() - broadcastStart).toFixed(2);
    const totalMs = +(performance.now() - totalStart).toFixed(2);

    const timing = {
      matchId,
      status: "ok",
      source: moderation.source || "unknown",
      rateLimitMs,
      wordListMs,
      llmMs,
      dbSaveMs,
      broadcastMs,
      totalMs,
    };
    this._onTiming?.(timing);
    this._logger?.info?.(
      `[chat] match=${matchId} status=ok source=${timing.source} rateLimitMs=${rateLimitMs} wordListMs=${wordListMs} llmMs=${llmMs} dbSaveMs=${dbSaveMs} broadcastMs=${broadcastMs} totalMs=${totalMs}`
    );

    return publicMessage;
  }

  async getRecentMessages(matchId, limit = this._recentLimit) {
    const ref = this._simulator?.parseMatchRef
      ? this._simulator.parseMatchRef(matchId)
      : this._simulator?.hasMatch(matchId)
        ? { isLive: true, matchId }
        : null;
    if (!ref) {
      return null;
    }

    const filter = { matchId: ref.matchId };
    if (!ref.isLive && ref.matchNumber) {
      filter.matchNumber = ref.matchNumber;
    }

    const docs = await this._chatModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    return docs.reverse().map(toPublicChatMessage);
  }
}
