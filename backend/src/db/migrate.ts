import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../config/env";
import { type DbPoolLike, createPool } from "./pool";

export const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, "migrations");

/**
 * Stable PostgreSQL session advisory lock ID used to serialize schema migrations
 * across concurrent app startups, CLI runs, and integration test suites.
 */
export const MIGRATION_ADVISORY_LOCK_ID = 482910472;

export async function runMigrations(
  pool: Pick<DbPoolLike, "connect">,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR
): Promise<string[]> {
  const client = await pool.connect();
  let lockAcquired = false;

  try {
    // 1. Serialize all migration checks and DDL across concurrent processes/connections.
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_ADVISORY_LOCK_ID]);
    lockAcquired = true;

    // 2. Ensure schema_migrations exists only AFTER holding the advisory lock.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const files = fs
      .readdirSync(migrationsDir)
      .filter((file) => file.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));

    // 3. Re-read applied migrations while holding the lock so waiting callers skip completed work.
    const appliedResult = await client.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations ORDER BY filename ASC"
    );
    const applied = new Set(appliedResult.rows.map((row) => row.filename));

    const newlyApplied: string[] = [];

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          const message =
            rollbackError instanceof Error ? rollbackError.message : "unknown rollback error";
          console.error("[migrate] Rollback failed:", message);
        }
        throw error;
      }
      newlyApplied.push(file);
    }

    return newlyApplied;
  } finally {
    if (lockAcquired) {
      try {
        await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_ID]);
      } catch (unlockError) {
        const message =
          unlockError instanceof Error ? unlockError.message : "unknown unlock error";
        console.error("[migrate] Advisory unlock failed:", message);
      }
    }
    client.release();
  }
}

if (require.main === module) {
  (async () => {
    const config = loadConfig();
    const pool = createPool(config);
    try {
      const applied = await runMigrations(pool);
      console.log(
        applied.length > 0
          ? `[migrate] Applied migrations: ${applied.join(", ")}`
          : "[migrate] Database is already up to date"
      );
    } finally {
      await pool.end();
    }
  })().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : "Unknown migration error";
    console.error(`[migrate] Failed: ${message}`);
    process.exit(1);
  });
}
