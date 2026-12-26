import net from "node:net";
import { z } from "zod";
import { AppError } from "../utils/AppError.js";

const MAX_ENDPOINT_LENGTH = 2048;

const EXACT_PUSH_HOSTS = new Set([
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
]);

const PUSH_HOST_SUFFIXES = [
  ".push.services.mozilla.com",
  ".push.apple.com",
  ".notify.windows.com",
];

const BASE64_URL_RE = /^[A-Za-z0-9\-_=]+$/;

export function isValidBrowserPushEndpoint(rawEndpoint) {
  if (
    typeof rawEndpoint !== "string" ||
    rawEndpoint.length < 16 ||
    rawEndpoint.length > MAX_ENDPOINT_LENGTH
  ) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  if (parsed.port && parsed.port !== "443") {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || net.isIP(host) !== 0) {
    return false;
  }

  if (EXACT_PUSH_HOSTS.has(host)) {
    return parsed.pathname.length > 1;
  }

  if (PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)) {
    return parsed.pathname.length > 1;
  }

  return false;
}

const subscribeSchema = z.object({
  endpoint: z
    .string({ error: "Subscription endpoint is required" })
    .trim()
    .refine(
      isValidBrowserPushEndpoint,
      "Push endpoint must be a valid HTTPS browser push service URL"
    ),
  keys: z.object({
    p256dh: z
      .string({ error: "Subscription p256dh key is required" })
      .trim()
      .min(32, "Invalid p256dh key")
      .max(200, "Invalid p256dh key")
      .refine((v) => BASE64_URL_RE.test(v), "Invalid p256dh key encoding"),
    auth: z
      .string({ error: "Subscription auth key is required" })
      .trim()
      .min(16, "Invalid auth key")
      .max(100, "Invalid auth key")
      .refine((v) => BASE64_URL_RE.test(v), "Invalid auth key encoding"),
  }),
  matchId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .default("demo"),
});

const unsubscribeSchema = z.object({
  endpoint: z
    .string({ error: "Subscription endpoint is required" })
    .trim()
    .refine(
      isValidBrowserPushEndpoint,
      "Push endpoint must be a valid HTTPS browser push service URL"
    ),
});

export function parsePushSubscriptionInput(body) {
  const source = body?.subscription && typeof body.subscription === "object"
    ? { ...body.subscription, matchId: body.matchId }
    : body ?? {};
  const result = subscribeSchema.safeParse(source);
  if (!result.success) {
    throw new AppError(400, result.error.issues[0]?.message || "Invalid push subscription");
  }
  return result.data;
}

export function parsePushUnsubscribeInput(body) {
  const source = body?.subscription && typeof body.subscription === "object"
    ? body.subscription
    : body ?? {};
  const result = unsubscribeSchema.safeParse(source);
  if (!result.success) {
    throw new AppError(400, result.error.issues[0]?.message || "Invalid push subscription");
  }
  return result.data;
}
