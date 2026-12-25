import { AppError } from "../utils/AppError.js";

export function notFoundHandler(_req, _res, next) {
  next(new AppError(404, "Route not found"));
}

export function errorHandler(err, _req, res, _next) {
  if (err?.type === "entity.parse.failed" || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({ error: "Invalid JSON payload" });
  }

  if (err?.type === "entity.too.large") {
    return res.status(400).json({ error: "Request body is too large" });
  }

  if (err?.code === 11000) {
    return res.status(409).json({ error: "An account with this email already exists" });
  }

  if (err instanceof AppError) {
    const payload = { error: err.message };
    if (err.details !== undefined) {
      payload.details = err.details;
    }
    return res.status(err.statusCode).json(payload);
  }

  console.error("Unhandled server error:", err?.message || "Unknown error");
  return res.status(500).json({ error: "Internal server error" });
}
