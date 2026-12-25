import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { seedAdmin } from "../src/config/seedAdmin.js";
import { User } from "../src/models/User.js";
import { clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

const TEST_JWT_SECRET = "test-jwt-secret-key-for-krikbuzz-live-suite";
const TEST_ADMIN_EMAIL = "admin@krikbuzz-test.local";
const TEST_ADMIN_PASSWORD = "AdminTestPassword!123";

let app;

beforeAll(async () => {
  await connectTestDb();
  app = createApp({ jwtSecret: TEST_JWT_SECRET });
});

beforeEach(async () => {
  await clearTestUsers();
});

afterAll(async () => {
  await clearTestUsers();
  await disconnectTestDb();
});

describe("GET /api/health", () => {
  it("returns { status: 'ok' }", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });
});

describe("POST /api/auth/signup", () => {
  it("creates a fan, normalizes email, strips role, hides passwordHash, and returns a token", async () => {
    const res = await request(app).post("/api/auth/signup").send({
      name: "  Virat Fan  ",
      email: "  FAN@Example.COM ",
      password: "strongpassword123",
      role: "admin",
    });

    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.user).toMatchObject({
      name: "Virat Fan",
      email: "fan@example.com",
      role: "fan",
    });
    expect(res.body.user.id).toBeTruthy();
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.user.password).toBeUndefined();

    const stored = await User.findOne({ email: "fan@example.com" }).select("+passwordHash");
    expect(stored).not.toBeNull();
    expect(stored.role).toBe("fan");
    expect(stored.passwordHash).not.toBe("strongpassword123");
  });

  it("rejects duplicate email with 409 even with different casing/whitespace", async () => {
    const first = await request(app).post("/api/auth/signup").send({
      name: "Alice",
      email: "alice@example.com",
      password: "password123",
    });
    expect(first.status).toBe(201);

    const second = await request(app).post("/api/auth/signup").send({
      name: "Alice Again",
      email: "  ALICE@Example.com  ",
      password: "anotherpassword123",
    });
    expect(second.status).toBe(409);
    expect(second.body.error).toBeTruthy();
    expect(second.body.stack).toBeUndefined();
  });

  it("handles two simultaneous signups with one email: one succeeds, one returns 409", async () => {
    const payload = {
      name: "Race User",
      email: "race@example.com",
      password: "password123",
    };

    const [resA, resB] = await Promise.all([
      request(app).post("/api/auth/signup").send(payload),
      request(app).post("/api/auth/signup").send(payload),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const count = await User.countDocuments({ email: "race@example.com" });
    expect(count).toBe(1);
  });

  it("rejects passwords shorter than 8 characters with 400", async () => {
    const res = await request(app).post("/api/auth/signup").send({
      name: "Short",
      email: "short@example.com",
      password: "1234567",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it("rejects passwords longer than 72 UTF-8 bytes with 400 (ASCII and multi-byte)", async () => {
    const asciiTooLong = await request(app).post("/api/auth/signup").send({
      name: "Long ASCII",
      email: "longascii@example.com",
      password: "a".repeat(73),
    });
    expect(asciiTooLong.status).toBe(400);

    // 19 4-byte emojis = 19 chars, 76 UTF-8 bytes (> 72)
    const multiByteTooLong = await request(app).post("/api/auth/signup").send({
      name: "Long Emoji",
      email: "longemoji@example.com",
      password: "🏏".repeat(19),
    });
    expect(multiByteTooLong.status).toBe(400);

    // Exactly 72 bytes should succeed
    const exactLimit = await request(app).post("/api/auth/signup").send({
      name: "Exact Limit",
      email: "exact@example.com",
      password: "a".repeat(72),
    });
    expect(exactLimit.status).toBe(201);
  });

  it("rejects invalid input and malformed JSON with 400 and no stack trace", async () => {
    const invalidInput = await request(app).post("/api/auth/signup").send({
      name: "",
      email: "not-an-email",
      password: "password123",
    });
    expect(invalidInput.status).toBe(400);
    expect(invalidInput.body.error).toBeTruthy();
    expect(invalidInput.body.stack).toBeUndefined();

    const malformedJson = await request(app)
      .post("/api/auth/signup")
      .set("Content-Type", "application/json")
      .send('{"email": "bad@example.com", ');
    expect(malformedJson.status).toBe(400);
    expect(malformedJson.body.error).toBeTruthy();
    expect(malformedJson.body.stack).toBeUndefined();
  });
});

describe("POST /api/auth/login", () => {
  it("logs in an existing user with normalized email and returns a token without passwordHash", async () => {
    await request(app).post("/api/auth/signup").send({
      name: "Rohit Fan",
      email: "rohit@example.com",
      password: "password123",
    });

    const res = await request(app).post("/api/auth/login").send({
      email: "  ROHIT@Example.com  ",
      password: "password123",
    });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.user).toMatchObject({
      name: "Rohit Fan",
      email: "rohit@example.com",
      role: "fan",
    });
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it("returns 401 with identical message for wrong email and wrong password", async () => {
    await request(app).post("/api/auth/signup").send({
      name: "Bumrah Fan",
      email: "bumrah@example.com",
      password: "correctpassword",
    });

    const wrongEmail = await request(app).post("/api/auth/login").send({
      email: "nobody@example.com",
      password: "correctpassword",
    });
    const wrongPassword = await request(app).post("/api/auth/login").send({
      email: "bumrah@example.com",
      password: "wrongpassword",
    });

    expect(wrongEmail.status).toBe(401);
    expect(wrongPassword.status).toBe(401);
    expect(wrongEmail.body).toEqual(wrongPassword.body);
  });
});

describe("POST /api/matches/:id/simulate (RBAC)", () => {
  it("returns 401 when token is missing, malformed, bad, or expired", async () => {
    const missing = await request(app).post("/api/matches/m1/simulate");
    expect(missing.status).toBe(401);

    const malformed = await request(app)
      .post("/api/matches/m1/simulate")
      .set("Authorization", "Token abc123");
    expect(malformed.status).toBe(401);

    const bad = await request(app)
      .post("/api/matches/m1/simulate")
      .set("Authorization", "Bearer not-a-real-jwt");
    expect(bad.status).toBe(401);

    const signup = await request(app).post("/api/auth/signup").send({
      name: "Expired Fan",
      email: "expired@example.com",
      password: "password123",
    });
    const expiredToken = jwt.sign(
      { sub: signup.body.user.id, role: "admin" },
      TEST_JWT_SECRET,
      { algorithm: "HS256", expiresIn: -10 }
    );
    const expired = await request(app)
      .post("/api/matches/m1/simulate")
      .set("Authorization", `Bearer ${expiredToken}`);
    expect(expired.status).toBe(401);
  });

  it("returns 403 when a fan calls the simulate route", async () => {
    const signup = await request(app).post("/api/auth/signup").send({
      name: "Regular Fan",
      email: "regular@example.com",
      password: "password123",
    });

    const res = await request(app)
      .post("/api/matches/ind-vs-aus/simulate")
      .set("Authorization", `Bearer ${signup.body.token}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toBeTruthy();
  });

  it("returns 200 placeholder when an admin calls the simulate route", async () => {
    await seedAdmin({
      adminEmail: TEST_ADMIN_EMAIL,
      adminPassword: TEST_ADMIN_PASSWORD,
    });

    const login = await request(app).post("/api/auth/login").send({
      email: TEST_ADMIN_EMAIL,
      password: TEST_ADMIN_PASSWORD,
    });
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe("admin");

    const res = await request(app)
      .post("/api/matches/ind-vs-aus/simulate")
      .set("Authorization", `Bearer ${login.body.token}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      matchId: "ind-vs-aus",
      status: "placeholder",
    });
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await request(app).get("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Route not found" });
  });
});
