import { loadConfig } from "../config/env";
import { bootstrapAdmin } from "../services/authService";
import { type DbPoolLike, createPool, withTransaction } from "./pool";

export const DEMO_MATCH_ID = "demo";

export interface SeedResult {
  demoMatchInserted: boolean;
}

export async function seedDemoMatch(pool: Pick<DbPoolLike, "connect">): Promise<SeedResult> {
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ id: string }>(
      `
      INSERT INTO matches (
        id,
        title,
        team_a,
        team_b,
        format,
        overs_limit,
        venue,
        status,
        batting_team,
        bowling_team,
        current_innings,
        runs,
        wickets,
        balls_bowled,
        target,
        result_summary
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, $13, $14, $15, $16
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING id;
      `,
      [
        DEMO_MATCH_ID,
        "India vs Australia — Krikbuzz Demo T20",
        "India",
        "Australia",
        "T20",
        20,
        "M. Chinnaswamy Stadium, Bengaluru",
        "live",
        "India",
        "Australia",
        1,
        0,
        0,
        0,
        null,
        null
      ]
    );

    return { demoMatchInserted: result.rowCount === 1 };
  });
}

if (require.main === module) {
  (async () => {
    const config = loadConfig();
    const pool = createPool(config);
    try {
      const result = await seedDemoMatch(pool);
      console.log(
        result.demoMatchInserted
          ? `[seed] Inserted demo match '${DEMO_MATCH_ID}'`
          : `[seed] Demo match '${DEMO_MATCH_ID}' already exists`
      );

      const adminResult = await bootstrapAdmin(pool, {
        email: config.adminEmail,
        password: config.adminPassword,
        name: config.adminName,
        bcryptRounds: config.bcryptRounds
      });
      if (adminResult.skipped) {
        console.log("[seed] Admin bootstrap skipped (ADMIN_EMAIL/ADMIN_PASSWORD not set)");
      } else {
        console.log(
          adminResult.created
            ? "[seed] Bootstrapped admin account"
            : "[seed] Admin account already exists"
        );
      }
    } finally {
      await pool.end();
    }
  })().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : "Unknown seed error";
    console.error(`[seed] Failed: ${message}`);
    process.exit(1);
  });
}
