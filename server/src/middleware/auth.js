import { User } from "../models/User.js";
import { AppError } from "../utils/AppError.js";
import { verifyToken } from "../utils/auth.js";

export function createRequireAuth(jwtSecret) {
  return async function requireAuth(req, _res, next) {
    const authHeader = req.get("authorization");
    if (!authHeader) {
      throw new AppError(401, "Authentication required");
    }

    const parts = authHeader.trim().split(/\s+/);
    if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer" || !parts[1]) {
      throw new AppError(401, "Invalid authorization header");
    }

    const token = parts[1];
    let payload;
    try {
      payload = verifyToken(token, jwtSecret);
    } catch (error) {
      if (error?.name === "TokenExpiredError") {
        throw new AppError(401, "Token expired");
      }
      throw new AppError(401, "Invalid token");
    }

    if (!payload || typeof payload.sub !== "string") {
      throw new AppError(401, "Invalid token");
    }

    let user;
    try {
      user = await User.findById(payload.sub).select("name email role createdAt");
    } catch {
      throw new AppError(401, "Invalid token");
    }

    if (!user) {
      throw new AppError(401, "Invalid token");
    }

    req.user = user;
    next();
  };
}

export function createOptionalAuth(jwtSecret) {
  return async function optionalAuth(req, _res, next) {
    const authHeader = req.get("authorization");
    if (!authHeader) {
      return next();
    }

    const parts = authHeader.trim().split(/\s+/);
    if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer" || !parts[1]) {
      throw new AppError(401, "Invalid authorization header");
    }

    const token = parts[1];
    let payload;
    try {
      payload = verifyToken(token, jwtSecret);
    } catch (error) {
      if (error?.name === "TokenExpiredError") {
        throw new AppError(401, "Token expired");
      }
      throw new AppError(401, "Invalid token");
    }

    if (!payload || typeof payload.sub !== "string") {
      throw new AppError(401, "Invalid token");
    }

    let user;
    try {
      user = await User.findById(payload.sub).select("name email role createdAt");
    } catch {
      throw new AppError(401, "Invalid token");
    }

    if (!user) {
      throw new AppError(401, "Invalid token");
    }

    req.user = user;
    return next();
  };
}

export function requireRole(...allowedRoles) {
  return function roleGuard(req, _res, next) {
    if (!req.user) {
      throw new AppError(401, "Authentication required");
    }
    if (!allowedRoles.includes(req.user.role)) {
      throw new AppError(403, "Forbidden: insufficient permissions");
    }
    next();
  };
}
