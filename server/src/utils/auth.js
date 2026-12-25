import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const BCRYPT_ROUNDS = 12;
const JWT_ALGORITHM = "HS256";
const DEFAULT_TOKEN_TTL = "7d";

export async function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function comparePassword(password, passwordHash) {
  return bcrypt.compare(password, passwordHash);
}

export function signToken(user, jwtSecret, options = {}) {
  return jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
    },
    jwtSecret,
    {
      algorithm: JWT_ALGORITHM,
      expiresIn: options.expiresIn ?? DEFAULT_TOKEN_TTL,
    }
  );
}

export function verifyToken(token, jwtSecret) {
  return jwt.verify(token, jwtSecret, {
    algorithms: [JWT_ALGORITHM],
  });
}
