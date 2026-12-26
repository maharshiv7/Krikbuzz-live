import mongoose from "mongoose";
import { AiQuotaUsage } from "../models/AiQuotaUsage.js";

export const DEFAULT_LLM_DAILY_LIMIT = 5000;
export const DEFAULT_RESERVED_MODERATION = 1000;
export const DEFAULT_RESERVED_ASK = 1000;

export function getUtcDateKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function readQuotaConfig(env = process.env, overrides = {}) {
  const dailyLimit = Math.max(
    0,
    Number(overrides.dailyLimit ?? env?.LLM_DAILY_LIMIT ?? DEFAULT_LLM_DAILY_LIMIT) || 0
  );
  let reservedModeration = Math.max(
    0,
    Number(
      overrides.reservedModeration ??
        env?.LLM_RESERVED_MODERATION ??
        DEFAULT_RESERVED_MODERATION
    ) || 0
  );
  let reservedAsk = Math.max(
    0,
    Number(overrides.reservedAsk ?? env?.LLM_RESERVED_ASK ?? DEFAULT_RESERVED_ASK) || 0
  );

  // Never let reservations sum above the overall daily limit.
  const totalReserved = reservedModeration + reservedAsk;
  if (totalReserved > dailyLimit && totalReserved > 0) {
    const scale = dailyLimit / totalReserved;
    reservedModeration = Math.floor(reservedModeration * scale);
    reservedAsk = Math.max(0, dailyLimit - reservedModeration);
  }

  return { dailyLimit, reservedModeration, reservedAsk };
}

export class QuotaManager {
  constructor({
    quotaModel = AiQuotaUsage,
    env = process.env,
    dailyLimit,
    reservedModeration,
    reservedAsk,
    logger = console,
  } = {}) {
    this._quotaModel = quotaModel;
    this._env = env;
    this._overrides = { dailyLimit, reservedModeration, reservedAsk };
    this._logger = logger;
  }

  getConfig() {
    return readQuotaConfig(this._env, this._overrides);
  }

  async consume(feature, { date = new Date() } = {}) {
    if (!["moderation", "ask", "commentary", "summary"].includes(feature)) {
      throw new Error(`Unknown quota feature: ${feature}`);
    }

    const { dailyLimit, reservedModeration, reservedAsk } = this.getConfig();
    if (dailyLimit <= 0) {
      return { allowed: false, reason: "daily_limit_zero", usage: null };
    }

    if (
      !this._quotaModel ||
      (this._quotaModel === AiQuotaUsage && mongoose.connection.readyState !== 1)
    ) {
      // Allow pure unit tests that do not attach MongoDB to run without hanging.
      return { allowed: true, reason: "db_disconnected_bypass", usage: null };
    }

    const dateKey = getUtcDateKey(date);

    // Compute atomic eligibility expression inside MongoDB update pipeline so concurrent
    // commentary calls can never consume quota reserved for moderation or Ask.
    const needMod = {
      $max: [0, { $subtract: [reservedModeration, { $ifNull: ["$moderation", 0] }] }],
    };
    const needAsk = {
      $max: [0, { $subtract: [reservedAsk, { $ifNull: ["$ask", 0] }] }],
    };
    const currentTotal = { $ifNull: ["$total", 0] };

    let canIncrementExpr;
    if (feature === "commentary" || feature === "summary") {
      canIncrementExpr = {
        $lt: [{ $add: [currentTotal, needMod, needAsk] }, dailyLimit],
      };
    } else if (feature === "moderation") {
      canIncrementExpr = {
        $and: [
          { $lt: [currentTotal, dailyLimit] },
          {
            $or: [
              { $lt: [{ $ifNull: ["$moderation", 0] }, reservedModeration] },
              { $lt: [{ $add: [currentTotal, needAsk] }, dailyLimit] },
            ],
          },
        ],
      };
    } else {
      canIncrementExpr = {
        $and: [
          { $lt: [currentTotal, dailyLimit] },
          {
            $or: [
              { $lt: [{ $ifNull: ["$ask", 0] }, reservedAsk] },
              { $lt: [{ $add: [currentTotal, needMod] }, dailyLimit] },
            ],
          },
        ],
      };
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const updated = await this._quotaModel.findOneAndUpdate(
          { dateKey },
          [
            {
              $set: {
                _allow: canIncrementExpr,
                total: currentTotal,
                moderation: { $ifNull: ["$moderation", 0] },
                ask: { $ifNull: ["$ask", 0] },
                commentary: { $ifNull: ["$commentary", 0] },
                summary: { $ifNull: ["$summary", 0] },
              },
            },
            {
              $set: {
                total: {
                  $cond: ["$_allow", { $add: ["$total", 1] }, "$total"],
                },
                [feature]: {
                  $cond: ["$_allow", { $add: [`$${feature}`, 1] }, `$${feature}`],
                },
                _lastAllowed: "$_allow",
              },
            },
            {
              $unset: "_allow",
            },
          ],
          {
            upsert: true,
            returnDocument: "after",
            updatePipeline: true,
          }
        );

        const docObj = updated?.toObject ? updated.toObject() : updated;
        const allowed = Boolean(docObj?._lastAllowed);
        return {
          allowed,
          reason: allowed ? null : `${feature}_daily_quota_exhausted`,
          usage: docObj
            ? {
                dateKey: docObj.dateKey,
                total: docObj.total,
                moderation: docObj.moderation,
                ask: docObj.ask,
                commentary: docObj.commentary,
                summary: docObj.summary ?? 0,
              }
            : null,
        };
      } catch (error) {
        if (error?.code === 11000 && attempt === 0) {
          continue;
        }
        this._logger?.warn?.(
          `[ai-quota] Failed to check quota for ${feature}:`,
          error?.message || error
        );
        return { allowed: true, reason: "quota_error_bypass", usage: null };
      }
    }

    return { allowed: false, reason: `${feature}_daily_quota_exhausted`, usage: null };
  }

  async getUsage(date = new Date()) {
    if (
      !this._quotaModel ||
      (this._quotaModel === AiQuotaUsage && mongoose.connection.readyState !== 1)
    ) {
      return null;
    }
    const doc = await this._quotaModel.findOne({ dateKey: getUtcDateKey(date) }).lean();
    return (
      doc || {
        dateKey: getUtcDateKey(date),
        total: 0,
        moderation: 0,
        ask: 0,
        commentary: 0,
      }
    );
  }
}

export const defaultQuotaManager = new QuotaManager();
