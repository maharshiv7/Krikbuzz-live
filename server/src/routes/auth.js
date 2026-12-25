import { Router } from "express";
import { User, toPublicUser } from "../models/User.js";
import { AppError } from "../utils/AppError.js";
import { comparePassword, hashPassword, signToken } from "../utils/auth.js";
import { loginSchema, parseBody, signupSchema } from "../utils/validation.js";

const INVALID_CREDENTIALS_MESSAGE = "Invalid email or password";

export function createAuthRouter(jwtSecret) {
  const router = Router();

  router.post("/signup", async (req, res) => {
    const { name, email, password } = parseBody(signupSchema, req.body);

    const passwordHash = await hashPassword(password);

    // Always force role to "fan" regardless of what the client sends.
    let user;
    try {
      user = await User.create({
        name,
        email,
        passwordHash,
        role: "fan",
      });
    } catch (error) {
      if (error?.code === 11000) {
        throw new AppError(409, "An account with this email already exists");
      }
      throw error;
    }

    const token = signToken(user, jwtSecret);
    res.status(201).json({
      token,
      user: toPublicUser(user),
    });
  });

  router.post("/login", async (req, res) => {
    const { email, password } = parseBody(loginSchema, req.body);

    const user = await User.findOne({ email }).select("+passwordHash");
    if (!user) {
      throw new AppError(401, INVALID_CREDENTIALS_MESSAGE);
    }

    const passwordMatches = await comparePassword(password, user.passwordHash);
    if (!passwordMatches) {
      throw new AppError(401, INVALID_CREDENTIALS_MESSAGE);
    }

    const token = signToken(user, jwtSecret);
    res.status(200).json({
      token,
      user: toPublicUser(user),
    });
  });

  return router;
}
