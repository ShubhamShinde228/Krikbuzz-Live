import fs from "node:fs";
import path from "node:path";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/env";
import { initializeDatabase } from "../src/db/init";
import { DEFAULT_MIGRATIONS_DIR, MIGRATION_ADVISORY_LOCK_ID, runMigrations } from "../src/db/migrate";
import { buildPoolConfig, withTransaction } from "../src/db/pool";
import { DEMO_MATCH_ID, seedDemoMatch } from "../src/db/seed";

function createFakeClient(handler?: (sql: string, values?: unknown[]) => unknown) {
  const executed: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    query: vi.fn(async (sql: string, values?: unknown[]) => {
      executed.push({ sql, values });
      if (handler) {
        return handler(sql, values);
      }
      return { rows: [], rowCount: 0 };
    }),
    release: vi.fn()
  };

  return { client: client as unknown as PoolClient, mocks: client, executed };
}

describe("Database pool and config", () => {
  it("caps the connection pool to a small size", () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://user:pass@localhost:5432/testdb",
      PG_POOL_MAX: "25",
      PG_SSL: "false"
    });

    const poolConfig = buildPoolConfig(config);
    expect(poolConfig.max).toBe(10);
    expect(poolConfig.idleTimeoutMillis).toBe(30000);
    expect(poolConfig.connectionTimeoutMillis).toBe(5000);
    expect(poolConfig.ssl).toBe(false);
  });

  it("throws when DATABASE_URL is missing", () => {
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: "" });
    expect(() => buildPoolConfig(config)).toThrow(/DATABASE_URL/);
  });

  it("commits on success and always releases client in withTransaction", async () => {
    const { client, mocks, executed } = createFakeClient();
    const pool = { connect: vi.fn().mockResolvedValue(client) };

    const value = await withTransaction(pool, async (tx) => {
      await tx.query("SELECT 1");
      return 42;
    });

    expect(value).toBe(42);
    expect(executed.map((e) => e.sql)).toEqual(["BEGIN", "SELECT 1", "COMMIT"]);
    expect(mocks.release).toHaveBeenCalledOnce();
  });

  it("rolls back on error and always releases client in withTransaction", async () => {
    const { client, mocks, executed } = createFakeClient(async (sql) => {
      if (sql === "INSERT FAIL") {
        throw new Error("constraint violation");
      }
      return { rows: [], rowCount: 0 };
    });
    const pool = { connect: vi.fn().mockResolvedValue(client) };

    await expect(
      withTransaction(pool, async (tx) => {
        await tx.query("INSERT FAIL");
      })
    ).rejects.toThrow("constraint violation");

    expect(executed.map((e) => e.sql)).toEqual(["BEGIN", "INSERT FAIL", "ROLLBACK"]);
    expect(mocks.release).toHaveBeenCalledOnce();
  });
});

describe("Database migrations and schema", () => {
  it("defines users, matches, balls, predictions, and chat_messages with FKs, constraints, and indexes", () => {
    const migrationPath = path.join(DEFAULT_MIGRATIONS_DIR, "001_initial_schema.sql");
    const sql = fs.readFileSync(migrationPath, "utf8");

    for (const table of ["users", "matches", "balls", "predictions", "chat_messages"]) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS\\s+${table}\\b`, "i"));
    }

    expect(sql).toMatch(/REFERENCES\s+matches\(id\)\s+ON DELETE CASCADE/i);
    expect(sql).toMatch(/REFERENCES\s+users\(id\)\s+ON DELETE CASCADE/i);
    expect(sql).toMatch(/REFERENCES\s+users\(id\)\s+ON DELETE SET NULL/i);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_predictions_no_over/i);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_balls_match_sequence_desc/i);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created_at/i);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_matches_status_created_at/i);
  });

  it("aligns users table in migration 002 for name, fan/admin roles, and case-insensitive email", () => {
    const migrationPath = path.join(DEFAULT_MIGRATIONS_DIR, "002_align_users_auth.sql");
    const sql = fs.readFileSync(migrationPath, "utf8");

    expect(sql).toMatch(/RENAME COLUMN username TO name/i);
    expect(sql).toMatch(/role IN \('fan', 'admin'\)/i);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower/i);
  });

  it("aligns matches and balls in migration 003 for seq, legal, and 1-based overs", () => {
    const migrationPath = path.join(DEFAULT_MIGRATIONS_DIR, "003_simulator_schema.sql");
    const sql = fs.readFileSync(migrationPath, "utf8");

    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS last_seq/i);
    expect(sql).toMatch(/RENAME COLUMN sequence_number TO seq/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS legal BOOLEAN/i);
    expect(sql).toMatch(/over_number >= 1/i);
    expect(sql).toMatch(/UNIQUE \(match_id, seq\)/i);
  });

  it("aligns predictions table in migration 004 with bucket checks, unique key, and indexes", () => {
    const migrationPath = path.join(DEFAULT_MIGRATIONS_DIR, "004_predictions_scoring.sql");
    const sql = fs.readFileSync(migrationPath, "utf8");

    expect(sql).toMatch(/UNIQUE \(match_id, user_id, innings, over_number\)/i);
    expect(sql).toMatch(/bucket IN \('0-5', '6-10', '11\+'\)/i);
    expect(sql).toMatch(/points IN \(0, 3, 10\)/i);
    expect(sql).toMatch(/idx_predictions_match_innings_over_unscored/i);
    expect(sql).toMatch(/idx_predictions_match_user_scored/i);
  });

  it("aligns chat_messages table in migration 005 with text, NOT NULL user_id, and chronological index", () => {
    const migrationPath = path.join(DEFAULT_MIGRATIONS_DIR, "005_chat_messages_align.sql");
    const sql = fs.readFileSync(migrationPath, "utf8");

    expect(sql).toMatch(/RENAME COLUMN message TO text/i);
    expect(sql).toMatch(/ALTER COLUMN user_id SET NOT NULL/i);
    expect(sql).toMatch(/moderation_category/i);
    expect(sql).toMatch(/idx_chat_messages_match_created_asc_id/i);
  });

  it("defines ball_commentaries outbox table in migration 006 with FK, unique key, and indexes", () => {
    const migrationPath = path.join(DEFAULT_MIGRATIONS_DIR, "006_ai_commentary.sql");
    const sql = fs.readFileSync(migrationPath, "utf8");

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS ball_commentaries/i);
    expect(sql).toMatch(/FOREIGN KEY \(match_id, seq\) REFERENCES balls\(match_id, seq\)/i);
    expect(sql).toMatch(/UNIQUE \(match_id, seq\)/i);
    expect(sql).toMatch(/idx_ball_commentaries_claimable/i);
  });

  it("acquires advisory lock before creating/reading schema_migrations and applies migrations transactionally", async () => {
    const { client, mocks, executed } = createFakeClient(async (sql) => {
      if (sql.includes("SELECT filename FROM schema_migrations")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });
    const pool = {
      connect: vi.fn().mockResolvedValue(client)
    };

    const applied = await runMigrations(pool);
    expect(applied).toEqual([
      "001_initial_schema.sql",
      "002_align_users_auth.sql",
      "003_simulator_schema.sql",
      "004_predictions_scoring.sql",
      "005_chat_messages_align.sql",
      "006_ai_commentary.sql"
    ]);

    // Lock acquired BEFORE creating or reading schema_migrations
    expect(executed[0]?.sql).toBe("SELECT pg_advisory_lock($1)");
    expect(executed[0]?.values).toEqual([MIGRATION_ADVISORY_LOCK_ID]);
    expect(executed[1]?.sql).toContain("CREATE TABLE IF NOT EXISTS schema_migrations");
    expect(executed[2]?.sql).toContain("SELECT filename FROM schema_migrations");

    // Per-migration transactions execute on the locked client
    expect(executed[3]?.sql).toBe("BEGIN");
    expect(executed[5]?.values).toEqual(["001_initial_schema.sql"]);
    expect(executed[6]?.sql).toBe("COMMIT");
    expect(executed[9]?.values).toEqual(["002_align_users_auth.sql"]);
    expect(executed[13]?.values).toEqual(["003_simulator_schema.sql"]);
    expect(executed[17]?.values).toEqual(["004_predictions_scoring.sql"]);
    expect(executed[21]?.values).toEqual(["005_chat_messages_align.sql"]);
    expect(executed[25]?.values).toEqual(["006_ai_commentary.sql"]);
    expect(executed[26]?.sql).toBe("COMMIT");

    // Lock released and client released exactly once in finally
    expect(executed[27]?.sql).toBe("SELECT pg_advisory_unlock($1)");
    expect(executed[27]?.values).toEqual([MIGRATION_ADVISORY_LOCK_ID]);
    expect(mocks.release).toHaveBeenCalledOnce();
  });

  it("re-reads applied migrations under lock and skips already applied ones", async () => {
    const { client, mocks, executed } = createFakeClient(async (sql) => {
      if (sql.includes("SELECT filename FROM schema_migrations")) {
        return {
          rows: [
            { filename: "001_initial_schema.sql" },
            { filename: "002_align_users_auth.sql" },
            { filename: "003_simulator_schema.sql" },
            { filename: "004_predictions_scoring.sql" },
            { filename: "005_chat_messages_align.sql" },
            { filename: "006_ai_commentary.sql" }
          ],
          rowCount: 6
        };
      }
      return { rows: [], rowCount: 0 };
    });
    const pool = {
      connect: vi.fn().mockResolvedValue(client)
    };

    const applied = await runMigrations(pool);
    expect(applied).toEqual([]);
    expect(executed[0]?.sql).toBe("SELECT pg_advisory_lock($1)");
    expect(executed[1]?.sql).toContain("CREATE TABLE IF NOT EXISTS schema_migrations");
    expect(executed[2]?.sql).toContain("SELECT filename FROM schema_migrations");
    expect(executed[3]?.sql).toBe("SELECT pg_advisory_unlock($1)");
    expect(mocks.release).toHaveBeenCalledOnce();
  });

  it("rolls back failed migration, unlocks advisory lock, and always releases client", async () => {
    const { client, mocks, executed } = createFakeClient(async (sql) => {
      if (sql.includes("SELECT filename FROM schema_migrations")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("CREATE TABLE IF NOT EXISTS users")) {
        throw new Error("simulated DDL failure");
      }
      return { rows: [], rowCount: 0 };
    });
    const pool = {
      connect: vi.fn().mockResolvedValue(client)
    };

    await expect(runMigrations(pool)).rejects.toThrow("simulated DDL failure");
    expect(executed.map((e) => e.sql)).toContain("ROLLBACK");
    expect(executed[executed.length - 1]?.sql).toBe("SELECT pg_advisory_unlock($1)");
    expect(executed[executed.length - 1]?.values).toEqual([MIGRATION_ADVISORY_LOCK_ID]);
    expect(mocks.release).toHaveBeenCalledOnce();
  });
});

describe("Demo match seeding and initializeDatabase", () => {
  it("seeds persistent demo match with ID 'demo' idempotently inside a transaction", async () => {
    const { client, mocks, executed } = createFakeClient(async (sql) => {
      if (sql.includes("INSERT INTO matches")) {
        return { rows: [{ id: DEMO_MATCH_ID }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const pool = { connect: vi.fn().mockResolvedValue(client) };

    const result = await seedDemoMatch(pool);
    expect(result.demoMatchInserted).toBe(true);
    expect(executed[0]?.sql).toBe("BEGIN");
    expect(executed[1]?.sql).toContain("ON CONFLICT (id) DO NOTHING");
    expect(executed[1]?.values?.[0]).toBe("demo");
    expect(executed[2]?.sql).toBe("COMMIT");
    expect(mocks.release).toHaveBeenCalledOnce();
  });

  it("runs migrations and seeding together via initializeDatabase", async () => {
    const { client } = createFakeClient(async (sql) => {
      if (sql.includes("INSERT INTO matches")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });
    const pool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("SELECT filename FROM schema_migrations")) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
      connect: vi.fn().mockResolvedValue(client)
    };

    const init = await initializeDatabase(pool);
    expect(init.appliedMigrations).toEqual([
      "001_initial_schema.sql",
      "002_align_users_auth.sql",
      "003_simulator_schema.sql",
      "004_predictions_scoring.sql",
      "005_chat_messages_align.sql",
      "006_ai_commentary.sql"
    ]);
    expect(init.seed.demoMatchInserted).toBe(false);
  });
});
