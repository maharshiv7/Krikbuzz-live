import cors from "cors";
import express from "express";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { createAuthRouter } from "./routes/auth.js";
import { createHealthRouter } from "./routes/health.js";
import { createMatchesRouter } from "./routes/matches.js";
import { createPushRouter } from "./routes/push.js";

function createCorsMiddleware(corsOrigins = []) {
  if (!corsOrigins || corsOrigins.length === 0) {
    return cors();
  }

  const allowed = new Set(corsOrigins.map((origin) => origin.replace(/\/+$/, "")));

  return cors({
    origin(origin, callback) {
      if (!origin) {
        return callback(null, true);
      }
      const normalized = origin.replace(/\/+$/, "");
      const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(
        normalized
      );
      if (isLocalhost || allowed.has(normalized)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
  });
}

export function createApp({
  jwtSecret,
  simulator = null,
  predictionService = null,
  chatService = null,
  askService = null,
  summaryService = null,
  pushService = null,
  corsOrigins = [],
}) {
  if (!jwtSecret || typeof jwtSecret !== "string") {
    throw new Error("createApp requires a non-empty jwtSecret");
  }

  const app = express();
  app.set("trust proxy", 1);

  app.use(createCorsMiddleware(corsOrigins));
  app.use(express.json({ limit: "100kb" }));

  app.use("/api/health", createHealthRouter());
  app.use("/api/auth", createAuthRouter(jwtSecret));
  app.use("/api/push", createPushRouter(jwtSecret, { pushService }));
  app.use(
    "/api/matches",
    createMatchesRouter(jwtSecret, {
      simulator,
      predictionService,
      chatService,
      askService,
      summaryService,
    })
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
