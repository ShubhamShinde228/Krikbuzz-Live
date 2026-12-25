import http from "node:http";
import { createApp } from "./app";
import { loadConfig, requireJwtSecret } from "./config/env";
import { initializeDatabase } from "./db/init";
import { createPool } from "./db/pool";
import { WsHub } from "./realtime/wsHub";
import { bootstrapAdmin } from "./services/authService";
import type { ChatMessage } from "./services/chatService";
import { AiModerationService } from "./services/moderationService";
import { getLeaderboard, reconcileUnscoredOvers } from "./services/predictionService";
import type { OverCompletedEvent } from "./services/predictionService";
import { SlidingWindowRateLimiter } from "./services/rateLimiter";
import { BallSimulator } from "./simulator/ballSimulator";

async function start(): Promise<void> {
  const config = loadConfig();
  const jwtSecret = requireJwtSecret(config);
  const pool = createPool(config);

  if (config.dbAutoInit) {
    const result = await initializeDatabase(pool);
    console.log(
      `[startup] DB initialized (appliedMigrations=${result.appliedMigrations.length}, demoMatchInserted=${result.seed.demoMatchInserted})`
    );
    const adminResult = await bootstrapAdmin(pool, {
      email: config.adminEmail,
      password: config.adminPassword,
      name: config.adminName,
      bcryptRounds: config.bcryptRounds
    });
    if (!adminResult.skipped) {
      console.log(
        `[startup] Admin bootstrap ${adminResult.created ? "created account" : "found existing account"}`
      );
    }
    const reconciled = await reconcileUnscoredOvers(pool, "demo");
    if (reconciled > 0) {
      console.log(`[startup] Reconciled ${reconciled} unscored prediction(s) for 'demo'`);
    }
  }

  let wsHub: WsHub | null = null;
  const onBallCommitted = (ball: Parameters<WsHub["broadcastBall"]>[0]) => {
    wsHub?.broadcastBall(ball);
  };

  const onOverCompleted = async (event: OverCompletedEvent) => {
    if (!wsHub) {
      return;
    }
    const leaderboard = await getLeaderboard(pool, event.matchId);
    wsHub.broadcastLeaderboard(event.matchId, leaderboard);
  };

  const onChatCommitted = (message: ChatMessage) => {
    wsHub?.broadcastChat(message.match_id, message);
  };

  const chatRateLimiter = new SlidingWindowRateLimiter({
    maxRequests: 5,
    windowMs: 10_000
  });

  const moderationService = new AiModerationService({
    apiKey: config.aiApiKey,
    baseUrl: config.aiBaseUrl,
    model: config.aiModel,
    timeoutMs: config.aiTimeoutMs
  });

  const app = createApp({
    pool,
    corsOrigin: config.corsOrigin,
    auth: {
      jwtSecret,
      jwtExpiresIn: config.jwtExpiresIn,
      bcryptRounds: config.bcryptRounds
    },
    onBallCommitted,
    onOverCompleted,
    chat: {
      rateLimiter: chatRateLimiter,
      moderationService,
      onChatCommitted
    }
  });

  const server = http.createServer(app);
  wsHub = new WsHub({
    server,
    pool,
    path: "/ws"
  });

  const simulator = new BallSimulator({
    pool,
    matchId: "demo",
    intervalMs: config.simulatorIntervalMs,
    onBallCommitted,
    onOverCompleted
  });

  server.listen(config.port, () => {
    console.log(`[startup] Krikbuzz Live API listening on port ${config.port} (${config.nodeEnv})`);
    console.log("[startup] Native WebSocket endpoint ready at /ws?matchId=<id>&since=<seq>");
    if (config.simulatorEnabled) {
      simulator.start();
      console.log(
        `[startup] Demo match simulator running every ${config.simulatorIntervalMs}ms`
      );
    }
  });

  const shutdown = (signal: string) => {
    console.log(`[shutdown] Received ${signal}, stopping simulator, WebSocket hub, and server...`);
    simulator.stop();
    void (async () => {
      try {
        await wsHub?.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await pool.end();
        console.log("[shutdown] Clean exit");
        process.exit(0);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown shutdown error";
        console.error(`[shutdown] Error during exit: ${message}`);
        process.exit(1);
      }
    })();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

start().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "Unknown startup error";
  console.error(`[startup] Fatal error: ${message}`);
  process.exit(1);
});
