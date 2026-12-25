import http from "node:http";
import path from "node:path";
import { createApp } from "./app";
import { loadConfig, requireJwtSecret } from "./config/env";
import { initializeDatabase } from "./db/init";
import { createPool } from "./db/pool";
import { WsHub } from "./realtime/wsHub";
import { OpenAiCompatibleAiProvider } from "./services/aiProvider";
import { bootstrapAdmin } from "./services/authService";
import type { ChatMessage } from "./services/chatService";
import { reconcileMissingCommentaryJobs } from "./services/commentaryService";
import { CommentaryWorker } from "./services/commentaryWorker";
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
    const reconciledPredictions = await reconcileUnscoredOvers(pool, "demo");
    if (reconciledPredictions > 0) {
      console.log(`[startup] Reconciled ${reconciledPredictions} unscored prediction(s) for 'demo'`);
    }
    const reconciledCommentary = await reconcileMissingCommentaryJobs(pool);
    if (reconciledCommentary > 0) {
      console.log(`[startup] Reconciled ${reconciledCommentary} missing commentary job(s)`);
    }
  }

  const aiProvider = new OpenAiCompatibleAiProvider({
    apiKey: config.aiApiKey,
    baseUrl: config.aiBaseUrl,
    model: config.aiModel,
    timeoutMs: config.aiTimeoutMs
  });

  let wsHub: WsHub | null = null;
  let commentaryWorker: CommentaryWorker | null = null;

  const onBallCommitted = (ball: Parameters<WsHub["broadcastBall"]>[0]) => {
    wsHub?.broadcastBall(ball);
    // Trigger async commentary processing AFTER ball broadcast without ever blocking.
    commentaryWorker?.kick();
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

  const askRateLimiter = new SlidingWindowRateLimiter({
    maxRequests: 10,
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
    },
    ask: {
      aiProvider: aiProvider.isConfigured() ? aiProvider : undefined,
      rateLimiter: askRateLimiter
    },
    staticClientDir:
      process.env.SERVE_CLIENT_DIST === "true"
        ? path.resolve(__dirname, "../../client/dist")
        : undefined
  });

  const server = http.createServer(app);
  wsHub = new WsHub({
    server,
    pool,
    path: "/ws"
  });

  commentaryWorker = new CommentaryWorker({
    pool,
    aiProvider,
    pollIntervalMs: config.commentaryPollIntervalMs,
    concurrency: config.commentaryConcurrency,
    maxAttempts: config.commentaryMaxAttempts,
    onCommentaryReady: (record) => {
      wsHub?.broadcastCommentary(record);
    }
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
    if (config.commentaryWorkerEnabled) {
      commentaryWorker?.start();
      console.log("[startup] Async AI commentary worker started");
    }
    if (config.simulatorEnabled) {
      simulator.start();
      console.log(
        `[startup] Demo match simulator running every ${config.simulatorIntervalMs}ms`
      );
    }
  });

  const shutdown = (signal: string) => {
    console.log(`[shutdown] Received ${signal}, stopping simulator, worker, WebSocket hub, and server...`);
    simulator.stop();
    void (async () => {
      try {
        await commentaryWorker?.stop();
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
