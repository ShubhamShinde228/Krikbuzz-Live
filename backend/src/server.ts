import { createApp } from "./app";
import { loadConfig, requireJwtSecret } from "./config/env";
import { initializeDatabase } from "./db/init";
import { createPool } from "./db/pool";
import { bootstrapAdmin } from "./services/authService";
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
  }

  const simulator = new BallSimulator({
    pool,
    matchId: "demo",
    intervalMs: config.simulatorIntervalMs
  });

  const app = createApp({
    pool,
    corsOrigin: config.corsOrigin,
    auth: {
      jwtSecret,
      jwtExpiresIn: config.jwtExpiresIn,
      bcryptRounds: config.bcryptRounds
    }
  });

  const server = app.listen(config.port, () => {
    console.log(`[startup] Krikbuzz Live API listening on port ${config.port} (${config.nodeEnv})`);
    if (config.simulatorEnabled) {
      simulator.start();
      console.log(
        `[startup] Demo match simulator running every ${config.simulatorIntervalMs}ms`
      );
    }
  });

  const shutdown = (signal: string) => {
    console.log(`[shutdown] Received ${signal}, stopping simulator and closing server...`);
    simulator.stop();
    server.close(async () => {
      try {
        await pool.end();
        console.log("[shutdown] Clean exit");
        process.exit(0);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown pool close error";
        console.error(`[shutdown] Error closing pool: ${message}`);
        process.exit(1);
      }
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

start().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "Unknown startup error";
  console.error(`[startup] Fatal error: ${message}`);
  process.exit(1);
});
