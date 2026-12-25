import cors from "cors";
import express from "express";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { createAuthRouter } from "./routes/auth.js";
import { createHealthRouter } from "./routes/health.js";
import { createMatchesRouter } from "./routes/matches.js";

export function createApp({ jwtSecret, simulator = null, predictionService = null }) {
  if (!jwtSecret || typeof jwtSecret !== "string") {
    throw new Error("createApp requires a non-empty jwtSecret");
  }

  const app = express();

  app.use(cors());
  app.use(express.json({ limit: "100kb" }));

  app.use("/api/health", createHealthRouter());
  app.use("/api/auth", createAuthRouter(jwtSecret));
  app.use(
    "/api/matches",
    createMatchesRouter(jwtSecret, { simulator, predictionService })
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
