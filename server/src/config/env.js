import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultEnvPath = path.resolve(__dirname, "../../.env");

const envSchema = z.object({
  MONGODB_URI: z
    .string({ error: "MONGODB_URI is required" })
    .trim()
    .min(1, "MONGODB_URI is required"),
  JWT_SECRET: z
    .string({ error: "JWT_SECRET is required" })
    .min(1, "JWT_SECRET is required"),
  ADMIN_EMAIL: z
    .string({ error: "ADMIN_EMAIL is required" })
    .trim()
    .toLowerCase()
    .pipe(z.email("ADMIN_EMAIL must be a valid email address")),
  ADMIN_PASSWORD: z
    .string({ error: "ADMIN_PASSWORD is required" })
    .min(8, "ADMIN_PASSWORD must be at least 8 characters")
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= 72,
      "ADMIN_PASSWORD must be at most 72 bytes"
    ),
  PORT: z.coerce
    .number({ error: "PORT must be a number" })
    .int("PORT must be an integer")
    .min(1, "PORT must be between 1 and 65535")
    .max(65535, "PORT must be between 1 and 65535")
    .default(4000),
  CORS_ORIGINS: z
    .string()
    .optional()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((item) => item.trim().replace(/\/+$/, ""))
        .filter(Boolean)
    ),
  LLM_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional(),
  GROQ_MODEL: z.string().optional(),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().optional(),
  LLM_DAILY_LIMIT: z.coerce.number().int().nonnegative().optional(),
  LLM_RESERVED_MODERATION: z.coerce.number().int().nonnegative().optional(),
  LLM_RESERVED_ASK: z.coerce.number().int().nonnegative().optional(),
  REDIS_URL: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : undefined)),
  VAPID_PUBLIC_KEY: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : undefined)),
  VAPID_PRIVATE_KEY: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : undefined)),
  VAPID_SUBJECT: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : "mailto:admin@krikbuzz.live")),
});

export function validateEnv(source = process.env) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const messages = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "ENV"}: ${issue.message}`
    );
    throw new Error(`Invalid environment configuration:\n- ${messages.join("\n- ")}`);
  }
  return result.data;
}

export function loadEnv({ envPath = defaultEnvPath, override = false } = {}) {
  dotenv.config({ path: envPath, override, quiet: true });
  return validateEnv(process.env);
}
