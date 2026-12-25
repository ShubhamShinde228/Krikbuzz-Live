import dotenv from "dotenv";

dotenv.config();

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  corsOrigin: string[];
  databaseUrl: string;
  pgPoolMax: number;
  pgIdleTimeoutMs: number;
  pgConnectionTimeoutMs: number;
  pgSsl: boolean;
  dbAutoInit: boolean;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid environment variable ${name}: expected a positive integer`);
  }
  return value;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(`Invalid boolean environment variable value: ${raw}`);
}

function parseNodeEnv(raw: string | undefined): "development" | "test" | "production" {
  if (!raw || raw === "development") return "development";
  if (raw === "test") return "test";
  if (raw === "production") return "production";
  throw new Error(`Invalid NODE_ENV: ${raw}`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = parseNodeEnv(env.NODE_ENV);
  const port = parsePositiveInt(env.PORT, 4000, "PORT");
  const corsOrigin = (env.CORS_ORIGIN ?? "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  const databaseUrl = (env.DATABASE_URL ?? "").trim();
  const pgPoolMax = parsePositiveInt(env.PG_POOL_MAX, 5, "PG_POOL_MAX");
  const pgIdleTimeoutMs = parsePositiveInt(env.PG_IDLE_TIMEOUT_MS, 30000, "PG_IDLE_TIMEOUT_MS");
  const pgConnectionTimeoutMs = parsePositiveInt(
    env.PG_CONNECTION_TIMEOUT_MS,
    5000,
    "PG_CONNECTION_TIMEOUT_MS"
  );
  const pgSsl = parseBoolean(env.PG_SSL, false);
  const dbAutoInit = parseBoolean(env.DB_AUTO_INIT, false);

  return {
    nodeEnv,
    port,
    corsOrigin,
    databaseUrl,
    pgPoolMax,
    pgIdleTimeoutMs,
    pgConnectionTimeoutMs,
    pgSsl,
    dbAutoInit
  };
}

export function requireDatabaseUrl(config: AppConfig): string {
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL environment variable is required");
  }
  return config.databaseUrl;
}
