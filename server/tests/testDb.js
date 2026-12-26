import mongoose from "mongoose";
import { connectDb, disconnectDb, extractDbName } from "../src/config/db.js";
import { loadEnv } from "../src/config/env.js";
import { AiQuotaUsage } from "../src/models/AiQuotaUsage.js";
import { AskRateLimit } from "../src/models/AskRateLimit.js";
import { Ball } from "../src/models/Ball.js";
import { ChatMessage } from "../src/models/ChatMessage.js";
import { ChatRateLimit } from "../src/models/ChatRateLimit.js";
import { InningsSummary } from "../src/models/InningsSummary.js";
import { Match } from "../src/models/Match.js";
import { Prediction } from "../src/models/Prediction.js";
import { SimulatorLock } from "../src/models/SimulatorLock.js";
import { User } from "../src/models/User.js";

const DEFAULT_TEST_DB_NAME = "krikbuzz_live_test";

function resolveTestDbConfig() {
  if (process.env.TEST_MONGODB_URI) {
    const testUri = process.env.TEST_MONGODB_URI;
    const testDbName = process.env.TEST_DB_NAME || extractDbName(testUri) || DEFAULT_TEST_DB_NAME;
    return {
      env: null,
      testUri,
      testDbName,
    };
  }

  const env = loadEnv();
  const primaryDbName = extractDbName(env.MONGODB_URI);

  const testUri = env.MONGODB_URI;
  const testDbName = process.env.TEST_DB_NAME || DEFAULT_TEST_DB_NAME;

  const sameHost = (() => {
    try {
      return new URL(testUri).host === new URL(env.MONGODB_URI).host;
    } catch {
      return testUri === env.MONGODB_URI;
    }
  })();

  if (sameHost && testDbName === primaryDbName) {
    throw new Error(
      `Refusing to run tests against the primary database ("${primaryDbName}"). Set TEST_MONGODB_URI or TEST_DB_NAME to a separate database.`
    );
  }

  return {
    env,
    testUri,
    testDbName,
  };
}

export async function connectTestDb() {
  const { env, testUri, testDbName } = resolveTestDbConfig();
  await connectDb(testUri, { dbName: testDbName });
  await Promise.all([
    User.init(),
    Ball.init(),
    Match.init(),
    SimulatorLock.init(),
    Prediction.init(),
    ChatMessage.init(),
    ChatRateLimit.init(),
    AskRateLimit.init(),
    AiQuotaUsage.init(),
    InningsSummary.init(),
  ]);
  return { env, testDbName: mongoose.connection.name };
}

export async function clearTestUsers() {
  if (mongoose.connection.readyState === 1) {
    await User.deleteMany({});
  }
}

export async function clearTestBalls() {
  if (mongoose.connection.readyState === 1) {
    await Promise.all([
      Ball.deleteMany({}),
      Match.deleteMany({}),
      SimulatorLock.deleteMany({}),
      Prediction.deleteMany({}),
      ChatMessage.deleteMany({}),
      ChatRateLimit.deleteMany({}),
      AskRateLimit.deleteMany({}),
      AiQuotaUsage.deleteMany({}),
      InningsSummary.deleteMany({}),
    ]);
  }
}

export async function disconnectTestDb() {
  await disconnectDb();
}
