import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../config/env";
import { type DbPoolLike, createPool, withTransaction } from "./pool";

export const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, "migrations");

export async function runMigrations(
  pool: Pick<DbPoolLike, "connect" | "query">,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR
): Promise<string[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  const appliedResult = await pool.query<{ filename: string }>(
    "SELECT filename FROM schema_migrations ORDER BY filename ASC"
  );
  const applied = new Set(appliedResult.rows.map((row) => row.filename));

  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }

    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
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
