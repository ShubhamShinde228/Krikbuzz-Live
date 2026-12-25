import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { commitNextBall } from "../src/services/matchService";
import { getLeaderboard, submitPrediction } from "../src/services/predictionService";

import { getSafeTestDatabaseUrl } from "./helpers/pgSafety";
const testDatabaseUrl = getSafeTestDatabaseUrl() ?? "";

/**
 * Real PostgreSQL integration test.
 * Skipped automatically unless TEST_DATABASE_URL is set to a dedicated test database.
 * Never point TEST_DATABASE_URL at a production database.
 */
describe.skipIf(!testDatabaseUrl)("Predictions PostgreSQL integration", () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 5 });
  const testMatchId = `pred_it_${Date.now()}`;
  let userId = "";

  beforeAll(async () => {
    await runMigrations(pool);
    const userRes = await pool.query<{ id: string }>(
      `
      INSERT INTO users (name, email, password_hash, role)
      VALUES ($1, $2, $3, 'fan')
      RETURNING id;
      `,
      ["Integration Fan", `pred_it_${Date.now()}@example.com`, "hashed-test-pw"]
    );
    userId = userRes.rows[0]!.id;

    await pool.query(
      `
      INSERT INTO matches (
        id, title, team_a, team_b, format, overs_limit, venue, status,
        batting_team, bowling_team, current_innings, runs, wickets, balls_bowled, last_seq
      )
      VALUES ($1, 'IT Match', 'India', 'Australia', 'T20', 2, 'Test Venue', 'live',
              'India', 'Australia', 1, 0, 0, 0, 0);
      `,
      [testMatchId]
    );
  });

  afterAll(async () => {
    await pool.query("DELETE FROM matches WHERE id = $1", [testMatchId]);
    if (userId) {
      await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    }
    await pool.end();
  });

  it("enforces FOR UPDATE locking, unique constraint, over scoring, and leaderboard persistence", async () => {
    const [r1, r2] = await Promise.allSettled([
      submitPrediction(pool, { matchId: testMatchId, userId, innings: 1, over: 1, bucket: "6-10" }),
      submitPrediction(pool, { matchId: testMatchId, userId, innings: 1, over: 1, bucket: "11+" })
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    for (let i = 0; i < 6; i++) {
      await commitNextBall(pool, testMatchId, {
        deliveryOverride: {
          batRuns: 1,
          extras: 0,
          extraType: null,
          totalRuns: 1,
          isWicket: false,
          wicketType: null,
          legal: true
        }
      });
    }

    const lb = await getLeaderboard(pool, testMatchId);
    expect(lb).toHaveLength(1);
    expect(lb[0]?.total_predictions).toBe(1);
    expect([3, 10]).toContain(lb[0]?.total_points);
  });
});
