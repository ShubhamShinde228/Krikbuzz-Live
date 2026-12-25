import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { getCommentariesSince } from "../src/services/commentaryService";
import { CommentaryWorker } from "../src/services/commentaryWorker";
import { commitNextBall } from "../src/services/matchService";

import { getSafeTestDatabaseUrl } from "./helpers/pgSafety";
const testDatabaseUrl = getSafeTestDatabaseUrl() ?? "";

describe.skipIf(!testDatabaseUrl)("AI Commentary PostgreSQL integration", () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 5 });
  const testMatchId = `ai_it_${Date.now()}`;

  beforeAll(async () => {
    await runMigrations(pool);
    await pool.query(
      `
      INSERT INTO matches (
        id, title, team_a, team_b, format, overs_limit, venue, status,
        batting_team, bowling_team, current_innings, runs, wickets, balls_bowled, last_seq
      )
      VALUES ($1, 'AI IT Match', 'India', 'Australia', 'T20', 20, 'Test Venue', 'live',
              'India', 'Australia', 1, 0, 0, 0, 0);
      `,
      [testMatchId]
    );
  });

  afterAll(async () => {
    await pool.query("DELETE FROM matches WHERE id = $1", [testMatchId]);
    await pool.end();
  });

  it("creates unique outbox row atomically and processes concurrently without double-claiming", async () => {
    await commitNextBall(pool, testMatchId, {
      deliveryOverride: { batRuns: 4, extras: 0, extraType: null, totalRuns: 4, isWicket: false, wicketType: null, legal: true }
    });

    const aiProvider = {
      completeJson: vi.fn().mockResolvedValue({ commentary: "Timed sweetly to the boundary." })
    };

    const w1 = new CommentaryWorker({ pool, aiProvider });
    const w2 = new CommentaryWorker({ pool, aiProvider });
    const results = (await Promise.all([w1.processOne(), w2.processOne()])).filter(Boolean);
    expect(results).toHaveLength(1);

    const commentaries = await getCommentariesSince(pool, testMatchId, 0);
    expect(commentaries).toHaveLength(1);
    expect(commentaries[0]?.source).toBe("ai");
  });
});
