import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { validateEnv } from "../src/config/env.js";
import { seedAdmin } from "../src/config/seedAdmin.js";
import { User } from "../src/models/User.js";
import { hashPassword } from "../src/utils/auth.js";
import { clearTestUsers, connectTestDb, disconnectTestDb } from "./testDb.js";

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  await clearTestUsers();
});

afterAll(async () => {
  await clearTestUsers();
  await disconnectTestDb();
});

describe("seedAdmin", () => {
  it("creates the admin once and is safe/idempotent on repeated startups", async () => {
    const first = await seedAdmin({
      adminEmail: "  Admin@Krikbuzz.Test  ",
      adminPassword: "AdminPassword!123",
    });
    expect(first.created).toBe(true);
    expect(first.user.role).toBe("admin");
    expect(first.user.email).toBe("admin@krikbuzz.test");

    const second = await seedAdmin({
      adminEmail: "admin@krikbuzz.test",
      adminPassword: "AdminPassword!123",
    });
    expect(second.created).toBe(false);

    const count = await User.countDocuments({ email: "admin@krikbuzz.test" });
    expect(count).toBe(1);
  });

  it("throws a clear error if the admin email already belongs to a fan", async () => {
    await User.create({
      name: "Existing Fan",
      email: "taken@krikbuzz.test",
      passwordHash: await hashPassword("FanPassword!123"),
      role: "fan",
    });

    await expect(
      seedAdmin({
        adminEmail: "taken@krikbuzz.test",
        adminPassword: "AdminPassword!123",
      })
    ).rejects.toThrow(/already belongs to a "fan" account/i);
  });
});

describe("validateEnv", () => {
  it("fails when required env variables are missing", () => {
    expect(() => validateEnv({})).toThrow(/MONGODB_URI/);
    expect(() =>
      validateEnv({
        MONGODB_URI: "mongodb://localhost:27017/test",
        ADMIN_EMAIL: "admin@example.com",
        ADMIN_PASSWORD: "password123",
      })
    ).toThrow(/JWT_SECRET/);
  });

  it("applies default PORT=4000 and normalizes ADMIN_EMAIL", () => {
    const result = validateEnv({
      MONGODB_URI: "mongodb://localhost:27017/app",
      JWT_SECRET: "super-secret",
      ADMIN_EMAIL: "  ADMIN@Example.com  ",
      ADMIN_PASSWORD: "password123",
    });

    expect(result.PORT).toBe(4000);
    expect(result.ADMIN_EMAIL).toBe("admin@example.com");
  });
});
