import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { getChatHistory, sendChatMessage } from "../src/services/chatService";
import { SlidingWindowRateLimiter } from "../src/services/rateLimiter";

import { getSafeTestDatabaseUrl } from "./helpers/pgSafety";
const testDatabaseUrl = getSafeTestDatabaseUrl() ?? "";

/**
 * Real PostgreSQL integration test for chat persistence and foreign keys.
 * Skipped automatically unless TEST_DATABASE_URL is set.
 */
describe.skipIf(!testDatabaseUrl)("Chat PostgreSQL integration", () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 5 });
  const testMatchId = `chat_it_${Date.now()}`;
  let userId = "";

  beforeAll(async () => {
    await runMigrations(pool);
    const userRes = await pool.query<{ id: string }>(
      `
      INSERT INTO users (name, email, password_hash, role)
      VALUES ($1, $2, $3, 'fan')
      RETURNING id;
      `,
      ["Chat Fan", `chat_it_${Date.now()}@example.com`, "hashed-test-pw"]
    );
    userId = userRes.rows[0]!.id;

    await pool.query(
      `
      INSERT INTO matches (
        id, title, team_a, team_b, format, overs_limit, venue, status,
        batting_team, bowling_team, current_innings, runs, wickets, balls_bowled, last_seq
      )
      VALUES ($1, 'Chat IT Match', 'India', 'Australia', 'T20', 20, 'Test Venue', 'live',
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

  it("persists approved messages and never stores blocked messages", async () => {
    const rateLimiter = new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000 });
    const moderateMessage = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true, category: "safe", reason: "Safe" })
      .mockResolvedValueOnce({ allowed: false, category: "harassment", reason: "Blocked" });

    const saved = await sendChatMessage(
      pool,
      { matchId: testMatchId, userId, userName: "Chat Fan", text: "Great match!" },
      { rateLimiter, moderationService: { moderateMessage } }
    );
    expect(saved.text).toBe("Great match!");

    await expect(
      sendChatMessage(
        pool,
        { matchId: testMatchId, userId, userName: "Chat Fan", text: "Abusive text" },
        { rateLimiter, moderationService: { moderateMessage } }
      )
    ).rejects.toMatchObject({ statusCode: 422 });

    const history = await getChatHistory(pool, testMatchId, 50);
    expect(history).toHaveLength(1);
    expect(history[0]?.id).toBe(saved.id);
    expect(history[0]?.name).toBe("Chat Fan");
  });
});
