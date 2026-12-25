import { type DbPoolLike } from "./pool";
import { runMigrations } from "./migrate";
import { type SeedResult, seedDemoMatch } from "./seed";

export interface DatabaseInitResult {
  appliedMigrations: string[];
  seed: SeedResult;
}

export async function initializeDatabase(
  pool: Pick<DbPoolLike, "connect" | "query">,
  migrationsDir?: string
): Promise<DatabaseInitResult> {
  const appliedMigrations = await runMigrations(pool, migrationsDir);
  const seed = await seedDemoMatch(pool);
  return { appliedMigrations, seed };
}
