import http from "node:http";
import { AskService } from "./ai/askService.js";
import { CommentaryService } from "./ai/commentaryService.js";
import { InningsSummaryService } from "./ai/inningsSummaryService.js";
import { createApp } from "./app.js";
import { connectDb, disconnectDb } from "./config/db.js";
import { loadEnv } from "./config/env.js";
import { seedAdmin } from "./config/seedAdmin.js";
import { ChatService } from "./chat/chatService.js";
import { AiQuotaUsage } from "./models/AiQuotaUsage.js";
import { AskRateLimit } from "./models/AskRateLimit.js";
import { Ball } from "./models/Ball.js";
import { ChatMessage } from "./models/ChatMessage.js";
import { ChatRateLimit } from "./models/ChatRateLimit.js";
import { InningsSummary } from "./models/InningsSummary.js";
import { Match } from "./models/Match.js";
import { Prediction } from "./models/Prediction.js";
import { PushRateLimit } from "./models/PushRateLimit.js";
import { PushSubscription } from "./models/PushSubscription.js";
import { SimulatorLock } from "./models/SimulatorLock.js";
import { User } from "./models/User.js";
import { PredictionService } from "./predictions/predictionService.js";
import { PushService } from "./push/pushService.js";
import { RedisBus } from "./realtime/redisBus.js";
import { MatchSimulator } from "./simulator/matchSimulator.js";
import { attachWebSocketServer } from "./ws/wsServer.js";

async function startServer() {
  const env = loadEnv();

  await connectDb(env.MONGODB_URI);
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
    PushSubscription.init(),
    PushRateLimit.init(),
  ]);
  await seedAdmin({
    adminEmail: env.ADMIN_EMAIL,
    adminPassword: env.ADMIN_PASSWORD,
  });

  const redisBus = new RedisBus({ redisUrl: env.REDIS_URL });
  await redisBus.connect();

  const simulator = new MatchSimulator({ redisBus });
  await simulator.init();

  const predictionService = new PredictionService({ simulator });
  predictionService.attach();
  await predictionService.recoverUnscoredOvers();

  const chatService = new ChatService({ simulator });
  const askService = new AskService({ simulator });
  let wsHub = null;
  const commentaryService = new CommentaryService({
    simulator,
    hasWatchers: (matchId) =>
      Boolean(wsHub && wsHub.getClientCount(matchId, { includeRemote: true }) > 0),
  });
  commentaryService.attach();

  const summaryService = new InningsSummaryService({ simulator });
  summaryService.attach();
  await summaryService.recoverMissingSummaries();

  const pushService = new PushService({
    simulator,
    vapidPublicKey: env.VAPID_PUBLIC_KEY,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY,
    vapidSubject: env.VAPID_SUBJECT,
  });
  pushService.attach();

  const app = createApp({
    jwtSecret: env.JWT_SECRET,
    simulator,
    predictionService,
    chatService,
    askService,
    summaryService,
    pushService,
    corsOrigins: env.CORS_ORIGINS,
  });
  const server = http.createServer(app);
  wsHub = attachWebSocketServer({
    server,
    simulator,
    predictionService,
    chatService,
    commentaryService,
    summaryService,
    redisBus,
  });

  server.listen(env.PORT, () => {
    console.log(
      `Krikbuzz Live server listening on port ${env.PORT}${
        redisBus.enabled ? ` (redis=${redisBus.isConnected() ? "connected" : "fallback-db"})` : ""
      }`
    );
    simulator.start();
  });

  const shutdown = async () => {
    await simulator.stop();
    pushService.detach();
    await pushService.flush();
    commentaryService.detach();
    await commentaryService.flush();
    summaryService.detach();
    await summaryService.flush();
    predictionService.detach();
    await predictionService.flush();
    await wsHub.close();
    await redisBus.close();
    server.close(async () => {
      await disconnectDb();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

startServer().catch(async (error) => {
  console.error("Failed to start server:", error.message);
  await disconnectDb();
  process.exit(1);
});
