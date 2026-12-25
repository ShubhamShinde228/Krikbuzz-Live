import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { DbPoolLike } from "./db/pool";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { createHealthRouter } from "./routes/health";
import { createMatchesRouter } from "./routes/matches";

export interface AppDependencies {
  pool: Pick<DbPoolLike, "query">;
  corsOrigin?: string[];
}

export function createApp({ pool, corsOrigin = ["http://localhost:5173"] }: AppDependencies): Express {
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
  app.use("/api/matches", createMatchesRouter(pool));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
