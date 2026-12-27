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
  pgCaCert: string;
  dbAutoInit: boolean;
  jwtSecret: string;
  jwtExpiresIn: string;
  bcryptRounds: number;
  adminEmail: string;
  adminPassword: string;
  adminName: string;
  simulatorEnabled: boolean;
  simulatorIntervalMs: number;
  aiApiKey: string;
  aiBaseUrl: string;
  aiModel: string;
  aiTimeoutMs: number;
  commentaryWorkerEnabled: boolean;
  commentaryPollIntervalMs: number;
  commentaryConcurrency: number;
  commentaryMaxAttempts: number;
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

function parseCaCert(raw: string | undefined): string {
  if (!raw || raw.trim() === "") {
    return "";
  }
  const trimmed = raw.trim();
  if (trimmed.includes("BEGIN CERTIFICATE")) {
    return trimmed.replace(/\\n/g, "\n");
  }
  // Allow base64-encoded PEM so single-line env vars work reliably on Render.
  const decoded = Buffer.from(trimmed, "base64").toString("utf8");
  return decoded.includes("BEGIN CERTIFICATE") ? decoded : trimmed;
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
  const pgCaCert = parseCaCert(env.PG_CA_CERT);
  const dbAutoInit = parseBoolean(env.DB_AUTO_INIT, false);

  const jwtSecret = (env.JWT_SECRET ?? "").trim();
  const jwtExpiresIn = (env.JWT_EXPIRES_IN ?? "24h").trim() || "24h";
  const bcryptRounds = parsePositiveInt(env.BCRYPT_ROUNDS, 10, "BCRYPT_ROUNDS");

  const adminEmail = (env.ADMIN_EMAIL ?? "").trim().toLowerCase();
  const adminPassword = env.ADMIN_PASSWORD ?? "";
  const adminName = (env.ADMIN_NAME ?? "Admin").trim() || "Admin";

  const simulatorEnabled = parseBoolean(env.SIMULATOR_ENABLED, true);
  const simulatorIntervalMs = parsePositiveInt(
    env.SIMULATOR_INTERVAL_MS,
    3000,
    "SIMULATOR_INTERVAL_MS"
  );

  const aiApiKey = (env.AI_API_KEY ?? "").trim();
  const aiBaseUrl = (env.AI_BASE_URL ?? "https://openrouter.ai/api/v1").trim();
  const aiModel = (env.AI_MODEL ?? "openai/gpt-4o-mini").trim();
  const aiTimeoutMs = parsePositiveInt(env.AI_TIMEOUT_MS, 5000, "AI_TIMEOUT_MS");
  const commentaryWorkerEnabled = parseBoolean(env.COMMENTARY_WORKER_ENABLED, true);
  const commentaryPollIntervalMs = parsePositiveInt(
    env.COMMENTARY_POLL_INTERVAL_MS,
    1000,
    "COMMENTARY_POLL_INTERVAL_MS"
  );
  const commentaryConcurrency = parsePositiveInt(
    env.COMMENTARY_CONCURRENCY,
    2,
    "COMMENTARY_CONCURRENCY"
  );
  const commentaryMaxAttempts = parsePositiveInt(
    env.COMMENTARY_MAX_ATTEMPTS,
    3,
    "COMMENTARY_MAX_ATTEMPTS"
  );

  return {
    nodeEnv,
    port,
    corsOrigin,
    databaseUrl,
    pgPoolMax,
    pgIdleTimeoutMs,
    pgConnectionTimeoutMs,
    pgSsl,
    pgCaCert,
    dbAutoInit,
    jwtSecret,
    jwtExpiresIn,
    bcryptRounds,
    adminEmail,
    adminPassword,
    adminName,
    simulatorEnabled,
    simulatorIntervalMs,
    aiApiKey,
    aiBaseUrl,
    aiModel,
    aiTimeoutMs,
    commentaryWorkerEnabled,
    commentaryPollIntervalMs,
    commentaryConcurrency,
    commentaryMaxAttempts
  };
}

export function requireDatabaseUrl(config: AppConfig): string {
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL environment variable is required");
  }
  return config.databaseUrl;
}

export function requireJwtSecret(config: AppConfig): string {
  if (!config.jwtSecret) {
    throw new Error("JWT_SECRET environment variable is required");
  }
  if (config.nodeEnv === "production" && config.jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters in production");
  }
  return config.jwtSecret;
}
