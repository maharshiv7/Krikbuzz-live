import { Router } from "express";
import { parseAskInput } from "../ai/askService.js";
import { parseChatInput } from "../chat/moderation.js";
import { createOptionalAuth, createRequireAuth, requireRole } from "../middleware/auth.js";
import { parsePredictionInput } from "../predictions/predictionRules.js";
import { AppError } from "../utils/AppError.js";

function parseSinceQuery(rawSince) {
  if (rawSince === undefined) {
    return 0;
  }

  if (typeof rawSince !== "string" || !/^\d+$/.test(rawSince)) {
    throw new AppError(400, "Query parameter 'since' must be a non-negative integer");
  }

  const parsed = Number(rawSince);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError(400, "Query parameter 'since' must be a non-negative integer");
  }

  return parsed;
}

export function createMatchesRouter(
  jwtSecret,
  {
    simulator = null,
    predictionService = null,
    chatService = null,
    askService = null,
    summaryService = null,
  } = {}
) {
  const router = Router();
  const requireAuth = createRequireAuth(jwtSecret);
  const optionalAuth = createOptionalAuth(jwtSecret);

  router.get("/", async (_req, res) => {
    const matches = simulator
      ? typeof simulator.listMatchesFresh === "function"
        ? await simulator.listMatchesFresh()
        : simulator.listMatches()
      : [];
    res.status(200).json({ matches });
  });

  router.get("/:id/balls", async (req, res) => {
    const since = parseSinceQuery(req.query.since);

    if (!simulator || !simulator.hasMatch(req.params.id)) {
      throw new AppError(404, "Match not found");
    }

    const balls = await simulator.getBallsSince(req.params.id, since);
    if (balls === null) {
      throw new AppError(404, "Match not found");
    }

    res.status(200).json({ balls });
  });

  router.post("/:id/simulate", requireAuth, requireRole("admin"), async (req, res) => {
    if (!simulator) {
      return res.status(200).json({
        message: "Match simulation is not implemented yet",
        matchId: req.params.id,
        status: "placeholder",
      });
    }

    if (!simulator.hasMatch(req.params.id)) {
      throw new AppError(404, "Match not found");
    }

    const ref =
      typeof simulator.parseMatchRef === "function"
        ? simulator.parseMatchRef(req.params.id)
        : { isLive: true };
    if (ref && !ref.isLive) {
      throw new AppError(409, "Completed match cannot be simulated");
    }

    const result = await simulator.simulateNextBall();
    return res.status(200).json(result);
  });

  router.post("/:id/predictions", requireAuth, async (req, res) => {
    const { innings, over, bucket } = parsePredictionInput(req.body);

    if (!simulator || !simulator.hasMatch(req.params.id)) {
      throw new AppError(404, "Match not found");
    }

    if (!predictionService) {
      throw new AppError(503, "Predictions service unavailable");
    }

    const prediction = await predictionService.placePrediction({
      userId: req.user._id,
      matchId: req.params.id,
      innings,
      over,
      bucket,
    });

    res.status(201).json({ prediction });
  });

  router.get("/:id/leaderboard", async (req, res) => {
    if (!simulator || !simulator.hasMatch(req.params.id)) {
      throw new AppError(404, "Match not found");
    }

    if (!predictionService) {
      return res.status(200).json({ leaderboard: [] });
    }

    const leaderboard = await predictionService.getLeaderboard(req.params.id);
    if (leaderboard === null) {
      throw new AppError(404, "Match not found");
    }

    return res.status(200).json({ leaderboard });
  });

  router.get("/:id/chat", async (req, res) => {
    if (!simulator || !simulator.hasMatch(req.params.id)) {
      throw new AppError(404, "Match not found");
    }

    if (!chatService) {
      return res.status(200).json({ messages: [] });
    }

    const messages = await chatService.getRecentMessages(req.params.id);
    if (messages === null) {
      throw new AppError(404, "Match not found");
    }

    return res.status(200).json({ messages });
  });

  router.post("/:id/chat", requireAuth, async (req, res) => {
    const { text } = parseChatInput(req.body);

    if (!simulator || !simulator.hasMatch(req.params.id)) {
      throw new AppError(404, "Match not found");
    }

    if (!chatService) {
      throw new AppError(503, "Chat service unavailable");
    }

    const message = await chatService.postMessage({
      matchId: req.params.id,
      user: req.user,
      text,
    });

    return res.status(201).json({ message });
  });

  router.post("/:id/ask", optionalAuth, async (req, res) => {
    const { question } = parseAskInput(req.body);

    if (!simulator || !simulator.hasMatch(req.params.id)) {
      throw new AppError(404, "Match not found");
    }

    if (!askService) {
      throw new AppError(503, "Ask service unavailable");
    }

    const rawIp = (req.ip || req.socket?.remoteAddress || "").trim();
    const ip = rawIp.replace(/^::ffff:/i, "") || null;

    const result = await askService.ask({
      matchId: req.params.id,
      question,
      userId: req.user?._id ?? null,
      ip,
    });

    return res.status(200).json(result);
  });

  router.get("/:id/summaries", async (req, res) => {
    if (!simulator || !simulator.hasMatch(req.params.id)) {
      throw new AppError(404, "Match not found");
    }

    if (!summaryService) {
      return res.status(200).json({ summaries: [] });
    }

    const summaries = await summaryService.getSummariesForMatch(req.params.id);
    if (summaries === null) {
      throw new AppError(404, "Match not found");
    }

    return res.status(200).json({ summaries });
  });

  return router;
}
