import { Router } from "express";
import { createRequireAuth, requireRole } from "../middleware/auth.js";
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

export function createMatchesRouter(jwtSecret, { simulator = null } = {}) {
  const router = Router();
  const requireAuth = createRequireAuth(jwtSecret);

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

    const result = await simulator.simulateNextBall();
    return res.status(200).json(result);
  });

  return router;
}
