import crypto from "node:crypto";
import * as webpush from "web-push";
import { Ball } from "../models/Ball.js";
import { PushRateLimit } from "../models/PushRateLimit.js";
import { PushSubscription } from "../models/PushSubscription.js";
import { formatOvers, getTeamsForInnings } from "../simulator/cricketRules.js";
import { DEMO_TEAMS } from "../simulator/teams.js";
import { AppError } from "../utils/AppError.js";

export const PUSH_ALERT_TTL_SECONDS = 60;
export const DEFAULT_PUSH_RATE_LIMIT_MAX = 10;
export const DEFAULT_PUSH_RATE_LIMIT_WINDOW_MS = 60_000;
const SEND_BATCH_SIZE = 20;

export function buildWicketNotificationPayload({
  matchId,
  wicketBall,
  inningsBalls,
  teams = DEMO_TEAMS,
}) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const ball of inningsBalls) {
    runs += Number(ball.batterRuns || 0) + Number(ball.extras || 0);
    if (ball.wicket) wickets += 1;
    if (ball.isLegal) legalBalls += 1;
  }

  const { battingTeam } = getTeamsForInnings(
    teams,
    wicketBall.matchNumber,
    wicketBall.innings
  );
  const shortName =
    battingTeam.shortName || battingTeam.name.slice(0, 3).toUpperCase();
  const overs = formatOvers(legalBalls);
  const batter = wicketBall.wicket?.playerOut || wicketBall.striker;
  const kind = wicketBall.wicket?.kind || "out";
  const bowler = wicketBall.bowler;

  const title = `WICKET! ${shortName} ${runs}/${wickets} (${overs} ov)`;
  const body =
    kind === "runout"
      ? `${batter} (run out) • Bowler: ${bowler}`
      : `${batter} (${kind}) b ${bowler}`;

  return {
    title,
    body,
    tag: `wicket-${matchId}-${wicketBall.seq}`,
    url: `/matches/${encodeURIComponent(matchId)}`,
    seq: wicketBall.seq,
    matchNumber: wicketBall.matchNumber,
    innings: wicketBall.innings,
  };
}

export class PushService {
  constructor({
    simulator,
    ballModel = Ball,
    subscriptionModel = PushSubscription,
    rateLimitModel = PushRateLimit,
    webpushClient = webpush,
    vapidPublicKey = process.env.VAPID_PUBLIC_KEY,
    vapidPrivateKey = process.env.VAPID_PRIVATE_KEY,
    vapidSubject = process.env.VAPID_SUBJECT || "mailto:admin@krikbuzz.live",
    teams = DEMO_TEAMS,
    bootSeq = null,
    maxAgeMs = PUSH_ALERT_TTL_SECONDS * 1000,
    rateLimitMax = DEFAULT_PUSH_RATE_LIMIT_MAX,
    rateLimitWindowMs = DEFAULT_PUSH_RATE_LIMIT_WINDOW_MS,
    logger = console,
  }) {
    this._simulator = simulator;
    this._ballModel = ballModel;
    this._subscriptionModel = subscriptionModel;
    this._rateLimitModel = rateLimitModel;
    this._webpush = webpushClient;
    this._publicKey = typeof vapidPublicKey === "string" ? vapidPublicKey.trim() : "";
    this._privateKey = typeof vapidPrivateKey === "string" ? vapidPrivateKey.trim() : "";
    this._subject =
      typeof vapidSubject === "string" && vapidSubject.trim()
        ? vapidSubject.trim()
        : "mailto:admin@krikbuzz.live";
    this._teams = teams;
    this._bootSeq =
      typeof bootSeq === "number"
        ? bootSeq
        : simulator?.getLatestEmittedSeq?.() ?? 0;
    this._maxAgeMs = maxAgeMs;
    this._rateLimitMax = rateLimitMax;
    this._rateLimitWindowMs = rateLimitWindowMs;
    this._logger = logger;

    this._attached = false;
    this._queue = Promise.resolve();
    this._onBall = this._handleBall.bind(this);
  }

  isConfigured() {
    return Boolean(this._publicKey && this._privateKey);
  }

  getPublicKey() {
    return this.isConfigured() ? this._publicKey : null;
  }

  attach() {
    if (this._attached || !this._simulator) {
      return;
    }
    this._bootSeq = Math.max(
      this._bootSeq,
      this._simulator.getLatestEmittedSeq?.() ?? 0
    );
    this._attached = true;
    this._simulator.on("ball", this._onBall);
  }

  detach() {
    if (!this._attached || !this._simulator) {
      return;
    }
    this._attached = false;
    this._simulator.off("ball", this._onBall);
  }

  async flush() {
    await this._queue;
  }

  async _consumeKeyRateLimit(key) {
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
            "Too many notification subscription requests. Please wait a moment and try again."
          );
        }
        return true;
      } catch (error) {
        if (error?.code === 11000 && attempt === 0) {
          continue;
        }
        throw error;
      }
    }

    return true;
  }

  async consumeRateLimit({ userId = null, ip = null } = {}) {
    if (userId) {
      await this._consumeKeyRateLimit(`push:user:${userId.toString()}`);
    }
    if (ip) {
      await this._consumeKeyRateLimit(`push:ip:${ip}`);
    }
  }

  async upsertSubscription({ endpoint, keys, matchId = "demo", userId = null, ip = null }) {
    if (!this._simulator?.hasMatch?.(matchId)) {
      throw new AppError(404, "Match not found");
    }

    await this.consumeRateLimit({ userId, ip });

    const doc = await this._subscriptionModel.findOneAndUpdate(
      { endpoint },
      {
        $set: {
          endpoint,
          keys: {
            p256dh: keys.p256dh,
            auth: keys.auth,
          },
          matchId,
          userId: userId ?? null,
        },
      },
      { upsert: true, returnDocument: "after" }
    );

    return {
      subscribed: true,
      matchId: doc.matchId,
    };
  }

  async removeSubscription({ endpoint, userId = null, ip = null }) {
    await this.consumeRateLimit({ userId, ip });
    const res = await this._subscriptionModel.deleteOne({ endpoint });
    return {
      subscribed: false,
      removed: (res?.deletedCount ?? 0) > 0,
    };
  }

  _handleBall(ball) {
    if (!this.isConfigured() || !ball?.wicket) {
      return;
    }
    // Only the active bowling instance sends push alerts, and never replays old balls after restart.
    if (!this._simulator?.hasLease?.()) {
      return;
    }
    if (typeof ball.seq !== "number" || ball.seq <= this._bootSeq) {
      return;
    }

    this._queue = this._queue
      .then(() => this._processWicketBall(ball))
      .catch((error) => {
        this._logger?.warn?.(
          `[push] Failed sending wicket alert seq=${ball.seq}:`,
          error?.message || error
        );
      });
  }

  async _processWicketBall(ball) {
    if (!this._simulator?.hasLease?.() || !this.isConfigured()) {
      return;
    }

    // Drop stale wickets older than 60s (e.g. recovered long after disconnect/restart).
    const ballTimeMs = ball.timestamp ? new Date(ball.timestamp).getTime() : Date.now();
    if (Number.isFinite(ballTimeMs) && Date.now() - ballTimeMs > this._maxAgeMs) {
      return;
    }

    // Atomic DB claim ensures at most one delivery per wicket even across failover.
    const claimedBall = await this._ballModel
      .findOneAndUpdate(
        {
          matchId: ball.matchId,
          seq: ball.seq,
          wicket: { $ne: null },
          wicketPushSent: { $ne: true },
        },
        { $set: { wicketPushSent: true } },
        { returnDocument: "after" }
      )
      .lean();

    if (!claimedBall || !claimedBall.wicket) {
      return;
    }

    const subscriptions = await this._subscriptionModel
      .find({ matchId: claimedBall.matchId })
      .lean();

    if (!subscriptions || subscriptions.length === 0) {
      return;
    }

    const inningsBalls = await this._ballModel
      .find({
        matchId: claimedBall.matchId,
        matchNumber: claimedBall.matchNumber,
        innings: claimedBall.innings,
        seq: { $lte: claimedBall.seq },
      })
      .sort({ seq: 1 })
      .lean();

    const payload = buildWicketNotificationPayload({
      matchId: claimedBall.matchId,
      wicketBall: claimedBall,
      inningsBalls,
      teams: this._teams,
    });
    const payloadJson = JSON.stringify(payload);

    const requestOptions = {
      TTL: PUSH_ALERT_TTL_SECONDS,
      urgency: "high",
      vapidDetails: {
        subject: this._subject,
        publicKey: this._publicKey,
        privateKey: this._privateKey,
      },
    };

    const expiredEndpoints = [];

    for (let i = 0; i < subscriptions.length; i += SEND_BATCH_SIZE) {
      const batch = subscriptions.slice(i, i + SEND_BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map((sub) =>
          this._webpush.sendNotification(
            { endpoint: sub.endpoint, keys: sub.keys },
            payloadJson,
            requestOptions
          )
        )
      );

      results.forEach((result, idx) => {
        if (result.status === "rejected") {
          const status = result.reason?.statusCode;
          if (status === 404 || status === 410) {
            expiredEndpoints.push(batch[idx].endpoint);
          } else {
            this._logger?.warn?.(
              `[push] sendNotification failed (status=${status || "err"}):`,
              result.reason?.message || result.reason
            );
          }
        }
      });
    }

    if (expiredEndpoints.length > 0) {
      await this._subscriptionModel.deleteMany({
        endpoint: { $in: expiredEndpoints },
      });
    }
  }
}
