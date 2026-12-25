import fs from "node:fs";
import path from "node:path";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { DbPoolLike } from "./db/pool";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { createAuthRouter } from "./routes/auth";
import { createHealthRouter } from "./routes/health";
import { createMatchesRouter } from "./routes/matches";
import type { AskMatchDependencies } from "./services/askMatchService";
import type { AuthOptions } from "./services/authService";
import type { SendChatDependencies } from "./services/chatService";
import type { BallEventListener, OverCompletedListener } from "./services/matchService";

export interface AppDependencies {
  pool: Pick<DbPoolLike, "query" | "connect">;
  corsOrigin?: string[];
  auth?: AuthOptions;
  onBallCommitted?: BallEventListener;
  onOverCompleted?: OverCompletedListener;
  chat?: SendChatDependencies;
  ask?: AskMatchDependencies;
  staticClientDir?: string;
}

export function createApp({
  pool,
  corsOrigin = ["http://localhost:5173"],
  auth,
  onBallCommitted,
  onOverCompleted,
  chat,
  ask,
  staticClientDir
}: AppDependencies): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(helmet());
  app.use(
    cors({
      origin: corsOrigin,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      credentials: true
    })
  );
  app.use(express.json({ limit: "64kb" }));

  app.use("/api/health", createHealthRouter());
  if (auth) {
    app.use("/api/auth", createAuthRouter(pool, auth));
  }
  app.use(
    "/api/matches",
    createMatchesRouter(pool, {
      jwtSecret: auth?.jwtSecret,
      onBallCommitted,
      onOverCompleted,
      chat,
      ask
    })
  );

  // Reserve /api/* for JSON 404 responses even when serving the SPA bundle.
  app.use("/api", notFoundHandler);

  if (staticClientDir && fs.existsSync(staticClientDir)) {
    const resolvedDir = path.resolve(staticClientDir);
    app.use(express.static(resolvedDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(resolvedDir, "index.html"));
    });
  } else {
    app.use(notFoundHandler);
  }

  app.use(errorHandler);

  return app;
}
