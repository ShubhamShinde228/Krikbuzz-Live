import { Pool, type PoolClient, type PoolConfig } from "pg";
import { type AppConfig, requireDatabaseUrl } from "../config/env";

export type DbPoolLike = Pick<Pool, "query" | "connect" | "end">;

function stripSslModeParam(connectionString: string): { cleaned: string; stripped: boolean } {
  try {
    const parsed = new URL(connectionString);
    const hadSslMode = parsed.searchParams.has("sslmode");
    parsed.searchParams.delete("sslmode");
    return { cleaned: parsed.toString(), stripped: hadSslMode };
  } catch {
    return { cleaned: connectionString, stripped: false };
  }
}

export function buildPoolConfig(config: AppConfig): PoolConfig {
  const rawConnectionString = requireDatabaseUrl(config);
  const hasCa = config.pgCaCert.includes("BEGIN CERTIFICATE");
  // pg-connection-string overrides the Pool `ssl` object (dropping `ca`) when `?sslmode=...`
  // is present in the URL. Removing `sslmode` when PG_CA_CERT is supplied ensures `ca` is used
  // while keeping strict TLS verification (rejectUnauthorized: true).
  const { cleaned: connectionString, stripped } = hasCa
    ? stripSslModeParam(rawConnectionString)
    : { cleaned: rawConnectionString, stripped: false };

  const useSsl = config.pgSsl || hasCa;
  console.log(
    `[db] Pool config: max=${Math.min(config.pgPoolMax, 10)}, ssl=${useSsl}, ca=${hasCa ? "loaded" : "missing"}, sslmodeStripped=${stripped}`
  );

  return {
    connectionString,
    // Intentionally small pool size for predictable resource usage and starter-tier DB limits.
    max: Math.min(config.pgPoolMax, 10),
    idleTimeoutMillis: config.pgIdleTimeoutMs,
    connectionTimeoutMillis: config.pgConnectionTimeoutMs,
    ssl: useSsl
      ? hasCa
        ? { rejectUnauthorized: true, ca: config.pgCaCert }
        : { rejectUnauthorized: true }
      : false
  };
}

export function createPool(config: AppConfig): Pool {
  const pool = new Pool(buildPoolConfig(config));
  pool.on("error", (err: Error) => {
    console.error("[db] Unexpected idle client error:", err.message);
  });
  return pool;
}

export async function withTransaction<T>(
  pool: Pick<DbPoolLike, "connect">,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      const message = rollbackError instanceof Error ? rollbackError.message : "unknown rollback error";
      console.error("[db] Rollback failed:", message);
    }
    throw error;
  } finally {
    client.release();
  }
}
