import { Router } from "express";
import { createOptionalAuth } from "../middleware/auth.js";
import {
  parsePushSubscriptionInput,
  parsePushUnsubscribeInput,
} from "../push/pushValidation.js";
import { AppError } from "../utils/AppError.js";

function getClientIp(req) {
  const rawIp = (req.ip || req.socket?.remoteAddress || "").trim();
  return rawIp.replace(/^::ffff:/i, "") || null;
}

export function createPushRouter(jwtSecret, { pushService = null } = {}) {
  const router = Router();
  const optionalAuth = createOptionalAuth(jwtSecret);

  router.get("/vapid-public-key", (_req, res) => {
    const publicKey = pushService?.getPublicKey?.() ?? null;
    res.status(200).json({
      enabled: Boolean(publicKey),
      publicKey,
    });
  });

  router.post("/subscribe", optionalAuth, async (req, res) => {
    if (!pushService || !pushService.isConfigured()) {
      throw new AppError(503, "Wicket push alerts are not configured on the server");
    }

    const { endpoint, keys, matchId } = parsePushSubscriptionInput(req.body);
    const result = await pushService.upsertSubscription({
      endpoint,
      keys,
      matchId,
      userId: req.user?._id ?? null,
      ip: getClientIp(req),
    });

    res.status(201).json(result);
  });

  router.delete("/subscribe", optionalAuth, async (req, res) => {
    if (!pushService) {
      return res.status(200).json({ subscribed: false, removed: false });
    }

    const { endpoint } = parsePushUnsubscribeInput(req.body);
    const result = await pushService.removeSubscription({
      endpoint,
      userId: req.user?._id ?? null,
      ip: getClientIp(req),
    });

    return res.status(200).json(result);
  });

  return router;
}
