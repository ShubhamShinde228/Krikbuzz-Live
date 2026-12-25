import type { PoolClient } from "pg";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { type AuthOptions, signAccessToken } from "../src/services/authService";
import type { BallRow, MatchRow } from "../src/services/matchService";
import type { PredictionBucket, PredictionRow } from "../src/services/predictionService";
import { SlidingWindowRateLimiter } from "../src/services/rateLimiter";

const AUTH: AuthOptions = {
  jwtSecret: "contract-test-secret-that-is-over-32-chars-long",
  jwtExpiresIn: "1h",
  bcryptRounds: 4
};

describe("API Contract Suite — All 10 Required Endpoints", () => {
  function buildContractApp() {
    const match: MatchRow = {
      id: "demo",
      title: "India vs Australia — Krikbuzz Demo T20",
      team_a: "India",
      team_b: "Australia",
      format: "T20",
      overs_limit: 20,
      venue: "Bengaluru",
      status: "live",
      batting_team: "India",
      bowling_team: "Australia",
      current_innings: 1,
      runs: 0,
      wickets: 0,
      balls_bowled: 0,
      last_seq: 0,
      target: null,
      result_summary: null,
      created_at: "2026-12-25T10:00:00.000Z",
      updated_at: "2026-12-25T10:00:00.000Z"
    };
    const users: Array<{ id: string; name: string; email: string; password_hash: string; role: "fan" | "admin" }> = [];
    const balls: BallRow[] = [];
    const predictions: PredictionRow[] = [];
    const chats: Array<{ id: number; match_id: string; user_id: string; text: string; created_at: string }> = [];

    const runQuery = async (sql: string, params: unknown[] = []) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO users")) {
        const u = {
          id: `u-${users.length + 1}`,
          name: String(params[0]),
          email: String(params[1]).toLowerCase(),
          password_hash: String(params[2]),
          role: "fan" as const
        };
        users.push(u);
        return { rows: [{ id: u.id, name: u.name, email: u.email, role: u.role }], rowCount: 1 };
      }
      if (sql.includes("FROM users") && sql.includes("lower(email)")) {
        const found = users.find((u) => u.email === String(params[0]).toLowerCase());
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes("FROM matches") && sql.includes("ORDER BY")) {
        return { rows: [{ ...match }], rowCount: 1 };
      }
      if (sql.includes("SELECT id FROM matches WHERE id = $1")) {
        return params[0] === "demo" ? { rows: [{ id: "demo" }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT id, current_innings, batting_team")) {
        return params[0] === "demo"
          ? { rows: [{ id: "demo", current_innings: match.current_innings, batting_team: match.batting_team }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM matches") && sql.includes("FOR UPDATE")) {
        return params[0] === "demo" ? { rows: [{ ...match }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (sql.includes("UPDATE matches")) {
        match.current_innings = Number(params[3]);
        match.runs = Number(params[4]);
        match.wickets = Number(params[5]);
        match.balls_bowled = Number(params[6]);
        match.last_seq = Number(params[7]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO balls")) {
        const b: BallRow = {
          id: balls.length + 1, match_id: String(params[0]), seq: Number(params[1]),
          innings: Number(params[2]), over_number: Number(params[3]), ball_number: Number(params[4]),
          batter: String(params[5]), non_striker_name: String(params[6]), bowler: String(params[7]),
          bat_runs: Number(params[8]), extras: Number(params[9]), extra_type: params[10] as BallRow["extra_type"],
          total_runs: Number(params[11]), is_wicket: Boolean(params[12]), wicket_type: params[13] as string | null,
          legal: Boolean(params[14]), total_score_after: Number(params[15]), wickets_after: Number(params[16]),
          legal_balls_after: Number(params[17]), commentary: null, created_at: new Date().toISOString()
        };
        balls.push(b);
        return { rows: [b], rowCount: 1 };
      }
      if (sql.includes("FROM balls") && sql.includes("seq > $2")) {
        const rows = balls.filter((b) => b.match_id === params[0] && b.seq > Number(params[1])).sort((a, b) => a.seq - b.seq);
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("SELECT EXISTS") && sql.includes("FROM balls")) {
        const exists = balls.some((b) => b.match_id === params[0] && b.innings === Number(params[1]) && b.over_number === Number(params[2]));
        return { rows: [{ exists }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO predictions")) {
        const p: PredictionRow = {
          id: predictions.length + 1, match_id: String(params[0]), user_id: String(params[1]),
          innings: Number(params[2]), over_number: Number(params[3]), bucket: params[4] as PredictionBucket,
          actual_runs: null, actual_bucket: null, points: null, scored_at: null, created_at: new Date().toISOString()
        };
        predictions.push(p);
        return { rows: [p], rowCount: 1 };
      }
      if (sql.includes("FROM predictions p") && sql.includes("JOIN users u")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO chat_messages")) {
        const c = { id: chats.length + 1, match_id: String(params[0]), user_id: String(params[1]), text: String(params[2]), created_at: new Date().toISOString() };
        chats.push(c);
        return { rows: [c], rowCount: 1 };
      }
      if (sql.includes("COALESCE(SUM(total_runs), 0) AS total_runs")) {
        const relevant = balls.filter((b) => b.match_id === params[0] && b.innings === Number(params[1]));
        return {
          rows: [{
            total_runs: relevant.reduce((s, b) => s + b.total_runs, 0),
            wickets: relevant.filter((b) => b.is_wicket).length,
            legal_balls: relevant.filter((b) => b.legal).length,
            ball_count: relevant.length
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    };

    const pool = {
      query: vi.fn(runQuery),
      connect: vi.fn(async () => ({ query: vi.fn(runQuery), release: vi.fn() }) as unknown as PoolClient)
    };

    const app = createApp({
      pool,
      auth: AUTH,
      chat: {
        rateLimiter: new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000 }),
        moderationService: {
          moderateMessage: vi.fn().mockResolvedValue({ allowed: true, category: "safe", reason: "Safe" })
        }
      }
    });

    return app;
  }

  it("verifies every required API endpoint contract and RBAC boundary", async () => {
    const app = buildContractApp();

    // 1. GET /api/health
    const health = await request(app).get("/api/health");
    expect(health.status).toBe(200);
    expect(health.text).toBe('{"status":"ok"}');

    // 2. POST /api/auth/signup
    const signup = await request(app).post("/api/auth/signup").send({
      name: "Contract Fan",
      email: "contract@example.com",
      password: "strongpassword123"
    });
    expect(signup.status).toBe(201);
    expect(signup.body.user.role).toBe("fan");
    const fanToken = String(signup.body.token);

    // 3. POST /api/auth/login
    const login = await request(app).post("/api/auth/login").send({
      email: "contract@example.com",
      password: "strongpassword123"
    });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTypeOf("string");

    // 4. GET /api/matches
    const matches = await request(app).get("/api/matches");
    expect(matches.status).toBe(200);
    expect(matches.body.matches[0].id).toBe("demo");

    // 6. POST /api/matches/:id/predictions (before over 1 starts)
    const pred = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(pred.status).toBe(201);

    // 10. POST /api/matches/:id/simulate (admin only)
    const simAsFan = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${fanToken}`);
    expect(simAsFan.status).toBe(403);

    const adminToken = signAccessToken(
      { id: "admin-1", name: "Admin", email: "admin@example.com", role: "admin" },
      AUTH.jwtSecret,
      "1h"
    );
    const simAsAdmin = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(simAsAdmin.status).toBe(201);
    expect(simAsAdmin.body.ball.seq).toBe(1);

    // 5. GET /api/matches/:id/balls?since=0
    const ballsRes = await request(app).get("/api/matches/demo/balls?since=0");
    expect(ballsRes.status).toBe(200);
    expect(ballsRes.body.balls).toHaveLength(1);

    // 7. GET /api/matches/:id/leaderboard
    const lb = await request(app).get("/api/matches/demo/leaderboard");
    expect(lb.status).toBe(200);
    expect(Array.isArray(lb.body.leaderboard)).toBe(true);

    // 8. POST /api/matches/:id/chat
    const chat = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "Great live match!" });
    expect(chat.status).toBe(201);
    expect(chat.body.message.text).toBe("Great live match!");

    // 9. POST /api/matches/:id/ask
    const ask = await request(app)
      .post("/api/matches/demo/ask")
      .send({ question: "What is the current score?" });
    expect(ask.status).toBe(200);
    expect(ask.body.answer).toBeTypeOf("string");
  });
});
