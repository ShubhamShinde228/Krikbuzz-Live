import http from "node:http";
import type { AddressInfo } from "node:net";
import type { PoolClient } from "pg";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/app";
import { WsHub } from "../src/realtime/wsHub";
import { type AuthOptions, signAccessToken } from "../src/services/authService";
import { type BallRow, type MatchRow, commitNextBall } from "../src/services/matchService";
import {
  type PredictionBucket,
  type PredictionRow,
  calculatePredictionPoints,
  getLeaderboard,
  reconcileUnscoredOvers,
  runsToBucket
} from "../src/services/predictionService";

const TEST_AUTH: AuthOptions = {
  jwtSecret: "test-only-jwt-secret-that-is-at-least-32-chars",
  jwtExpiresIn: "1h",
  bcryptRounds: 4
};

interface TestUser {
  id: string;
  name: string;
  email: string;
  role: "fan" | "admin";
}

function createInMemoryPredictionPool(initialMatch?: Partial<MatchRow>, initialUsers: TestUser[] = []) {
  let match: MatchRow | null = initialMatch
    ? {
        id: initialMatch.id ?? "demo",
        title: "India vs Australia — Krikbuzz Demo T20",
        team_a: "India",
        team_b: "Australia",
        format: "T20",
        overs_limit: initialMatch.overs_limit ?? 20,
        venue: "Bengaluru",
        status: "live",
        batting_team: initialMatch.batting_team ?? "India",
        bowling_team: initialMatch.bowling_team ?? "Australia",
        current_innings: initialMatch.current_innings ?? 1,
        runs: initialMatch.runs ?? 0,
        wickets: initialMatch.wickets ?? 0,
        balls_bowled: initialMatch.balls_bowled ?? 0,
        last_seq: initialMatch.last_seq ?? 0,
        target: initialMatch.target ?? null,
        result_summary: null,
        created_at: "2026-12-25T10:00:00.000Z",
        updated_at: "2026-12-25T10:00:00.000Z"
      }
    : null;

  const users = new Map<string, TestUser>(initialUsers.map((u) => [u.id, u]));
  const balls: BallRow[] = [];
  const predictions: PredictionRow[] = [];
  let lockChain = Promise.resolve();

  const runQuery = async (sql: string, params: unknown[] = []) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes("INSERT INTO matches") && sql.includes("'demo'")) {
      if (!match) {
        match = {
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
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes("FROM matches") && sql.includes("FOR UPDATE")) {
      const id = String(params[0]);
      if (match && match.id === id) {
        return { rows: [{ ...match }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes("UPDATE matches")) {
      if (match) {
        match = {
          ...match,
          batting_team: String(params[1]),
          bowling_team: String(params[2]),
          current_innings: Number(params[3]),
          runs: Number(params[4]),
          wickets: Number(params[5]),
          balls_bowled: Number(params[6]),
          last_seq: Number(params[7]),
          target: params[8] === null ? null : Number(params[8])
        };
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes("INSERT INTO balls")) {
      const row: BallRow = {
        id: balls.length + 1,
        match_id: String(params[0]),
        seq: Number(params[1]),
        innings: Number(params[2]),
        over_number: Number(params[3]),
        ball_number: Number(params[4]),
        batter: String(params[5]),
        non_striker_name: String(params[6]),
        bowler: String(params[7]),
        bat_runs: Number(params[8]),
        extras: Number(params[9]),
        extra_type: (params[10] ?? null) as BallRow["extra_type"],
        total_runs: Number(params[11]),
        is_wicket: Boolean(params[12]),
        wicket_type: (params[13] ?? null) as string | null,
        legal: Boolean(params[14]),
        total_score_after: Number(params[15]),
        wickets_after: Number(params[16]),
        legal_balls_after: Number(params[17]),
        commentary: (params[18] ?? null) as string | null,
        created_at: new Date().toISOString()
      };
      balls.push(row);
      return { rows: [row], rowCount: 1 };
    }

    if (sql.includes("SELECT EXISTS") && sql.includes("FROM balls")) {
      const matchId = String(params[0]);
      const innings = Number(params[1]);
      const overNumber = Number(params[2]);
      const exists = balls.some(
        (b) => b.match_id === matchId && b.innings === innings && b.over_number === overNumber
      );
      return { rows: [{ exists }], rowCount: 1 };
    }

    if (sql.includes("SUM(total_runs)") && sql.includes("FROM balls")) {
      const matchId = String(params[0]);
      const innings = Number(params[1]);
      const overNumber = Number(params[2]);
      const totalRuns = balls
        .filter((b) => b.match_id === matchId && b.innings === innings && b.over_number === overNumber)
        .reduce((sum, b) => sum + b.total_runs, 0);
      return { rows: [{ total_runs: totalRuns }], rowCount: 1 };
    }

    if (sql.includes("INSERT INTO predictions")) {
      const [matchId, userId, innings, overNumber, bucket] = params as [
        string,
        string,
        number,
        number,
        PredictionBucket
      ];
      const dup = predictions.some(
        (p) =>
          p.match_id === matchId &&
          p.user_id === userId &&
          p.innings === innings &&
          p.over_number === overNumber
      );
      if (dup) {
        const err = new Error("duplicate key value violates unique constraint") as Error & {
          code: string;
        };
        err.code = "23505";
        throw err;
      }
      const created: PredictionRow = {
        id: predictions.length + 1,
        match_id: matchId,
        user_id: userId,
        innings,
        over_number: overNumber,
        bucket,
        actual_runs: null,
        actual_bucket: null,
        points: null,
        scored_at: null,
        created_at: new Date().toISOString()
      };
      predictions.push(created);
      return { rows: [{ ...created }], rowCount: 1 };
    }

    if (sql.includes("SELECT id, bucket") && sql.includes("FROM predictions") && sql.includes("scored_at IS NULL")) {
      const matchId = String(params[0]);
      const innings = Number(params[1]);
      const overNumber = Number(params[2]);
      const rows = predictions
        .filter(
          (p) =>
            p.match_id === matchId &&
            p.innings === innings &&
            p.over_number === overNumber &&
            p.scored_at === null
        )
        .map((p) => ({ id: p.id, bucket: p.bucket }));
      return { rows, rowCount: rows.length };
    }

    if (sql.includes("UPDATE predictions")) {
      const [id, actualRuns, actualBucket, points] = params as [
        number | string,
        number,
        PredictionBucket,
        number
      ];
      const target = predictions.find((p) => String(p.id) === String(id) && p.scored_at === null);
      if (!target) {
        return { rows: [], rowCount: 0 };
      }
      target.actual_runs = actualRuns;
      target.actual_bucket = actualBucket;
      target.points = points;
      target.scored_at = new Date().toISOString();
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes("SELECT DISTINCT p.innings, p.over_number")) {
      const matchId = String(params[0]);
      const seen = new Set<string>();
      const rows: Array<{ innings: number; over_number: number }> = [];
      for (const p of predictions) {
        if (p.match_id !== matchId || p.scored_at !== null) continue;
        const legalCount = balls.filter(
          (b) =>
            b.match_id === matchId &&
            b.innings === p.innings &&
            b.over_number === p.over_number &&
            b.legal
        ).length;
        const earlierInnings = match !== null && p.innings < match.current_innings;
        if (legalCount >= 6 || earlierInnings) {
          const key = `${p.innings}:${p.over_number}`;
          if (!seen.has(key)) {
            seen.add(key);
            rows.push({ innings: p.innings, over_number: p.over_number });
          }
        }
      }
      rows.sort((a, b) => a.innings - b.innings || a.over_number - b.over_number);
      return { rows, rowCount: rows.length };
    }

    if (sql.includes("FROM predictions p") && sql.includes("JOIN users u")) {
      const matchId = String(params[0]);
      const grouped = new Map<
        string,
        { user_id: string; name: string; total_points: number; correct_predictions: number; total_predictions: number }
      >();

      for (const p of predictions) {
        if (p.match_id !== matchId) continue;
        const user = users.get(p.user_id);
        if (!user) continue;
        let entry = grouped.get(p.user_id);
        if (!entry) {
          entry = {
            user_id: user.id,
            name: user.name,
            total_points: 0,
            correct_predictions: 0,
            total_predictions: 0
          };
          grouped.set(p.user_id, entry);
        }
        entry.total_predictions += 1;
        if (p.scored_at !== null && p.points !== null) {
          entry.total_points += p.points;
          if (p.points === 10) {
            entry.correct_predictions += 1;
          }
        }
      }

      const rows = Array.from(grouped.values()).sort((a, b) => {
        if (b.total_points !== a.total_points) return b.total_points - a.total_points;
        if (b.correct_predictions !== a.correct_predictions) {
          return b.correct_predictions - a.correct_predictions;
        }
        return a.name.localeCompare(b.name);
      });

      return { rows, rowCount: rows.length };
    }

    return { rows: [], rowCount: 0 };
  };

  // Serialize transactions to mirror PostgreSQL SELECT ... FOR UPDATE row locking.
  const connect = vi.fn(async () => {
    let releaseLock!: () => void;
    const prevLock = lockChain;
    lockChain = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await prevLock;

    const client = {
      query: vi.fn(runQuery),
      release: vi.fn(() => {
        releaseLock();
      })
    };
    return client as unknown as PoolClient;
  });

  const pool = {
    query: vi.fn(runQuery),
    connect
  };

  return { pool, balls, predictions, getMatch: () => match };
}

function fanToken(user: TestUser): string {
  return signAccessToken(user, TEST_AUTH.jwtSecret, "1h");
}

describe("Prediction bucket & scoring helpers", () => {
  it("maps total runs into the correct buckets", () => {
    expect(runsToBucket(0)).toBe("0-5");
    expect(runsToBucket(5)).toBe("0-5");
    expect(runsToBucket(6)).toBe("6-10");
    expect(runsToBucket(10)).toBe("6-10");
    expect(runsToBucket(11)).toBe("11+");
    expect(runsToBucket(24)).toBe("11+");
  });

  it("awards 10 for exact, 3 for adjacent, and 0 for non-adjacent", () => {
    expect(calculatePredictionPoints("0-5", 4)).toEqual({ actualBucket: "0-5", points: 10 });
    expect(calculatePredictionPoints("0-5", 8)).toEqual({ actualBucket: "6-10", points: 3 });
    expect(calculatePredictionPoints("6-10", 12)).toEqual({ actualBucket: "11+", points: 3 });
    expect(calculatePredictionPoints("11+", 4)).toEqual({ actualBucket: "0-5", points: 0 });
  });
});

describe("A. Authentication & B. Validation on POST /api/matches/:id/predictions", () => {
  const fan: TestUser = { id: "u-fan", name: "Aarav", email: "aarav@example.com", role: "fan" };
  const admin: TestUser = { id: "u-admin", name: "Admin", email: "admin@example.com", role: "admin" };

  it("rejects unauthenticated and admin prediction requests, accepts fan", async () => {
    const { pool } = createInMemoryPredictionPool({ id: "demo" }, [fan, admin]);
    const app = createApp({ pool, auth: TEST_AUTH });

    const unauth = await request(app)
      .post("/api/matches/demo/predictions")
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(unauth.status).toBe(401);

    const adminRes = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken(admin)}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(adminRes.status).toBe(403);

    const fanRes = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken(fan)}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(fanRes.status).toBe(201);
    expect(fanRes.body.prediction.bucket).toBe("6-10");
    expect(fanRes.body.prediction.innings).toBe(1);
    expect(fanRes.body.prediction.over).toBe(1);
  });

  it("rejects invalid bucket, innings, over, and unknown match", async () => {
    const { pool } = createInMemoryPredictionPool({ id: "demo" }, [fan]);
    const app = createApp({ pool, auth: TEST_AUTH });
    const authHeader = `Bearer ${fanToken(fan)}`;

    const badBucket = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", authHeader)
      .send({ innings: 1, over: 1, bucket: "15-20" });
    expect(badBucket.status).toBe(400);

    const badInnings = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", authHeader)
      .send({ innings: 0, over: 1, bucket: "0-5" });
    expect(badInnings.status).toBe(400);

    const badOver = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", authHeader)
      .send({ innings: 1, over: -1, bucket: "0-5" });
    expect(badOver.status).toBe(400);

    const unknownMatch = await request(app)
      .post("/api/matches/missing-match/predictions")
      .set("Authorization", authHeader)
      .send({ innings: 1, over: 1, bucket: "0-5" });
    expect(unknownMatch.status).toBe(404);
  });
});

describe("C. Prediction locking and concurrency", () => {
  const fan: TestUser = { id: "u-1", name: "Priya", email: "priya@example.com", role: "fan" };

  it("locks over immediately after first delivery (even an illegal wide) and allows upcoming over", async () => {
    const { pool } = createInMemoryPredictionPool({ id: "demo" }, [fan]);
    const app = createApp({ pool, auth: TEST_AUTH });
    const authHeader = `Bearer ${fanToken(fan)}`;

    // Bowl a wide on ball 1 of over 1 (balls_bowled stays 0!)
    await commitNextBall(pool, "demo", {
      deliveryOverride: {
        batRuns: 0,
        extras: 1,
        extraType: "wide",
        totalRuns: 1,
        isWicket: false,
        wicketType: null,
        legal: false
      }
    });

    const lockedOver1 = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", authHeader)
      .send({ innings: 1, over: 1, bucket: "0-5" });
    expect(lockedOver1.status).toBe(409);
    expect(lockedOver1.body.code).toBe("OVER_LOCKED");

    // Far-future over 3 is rejected because only upcoming over 2 is open.
    const farOver = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", authHeader)
      .send({ innings: 1, over: 3, bucket: "6-10" });
    expect(farOver.status).toBe(409);
    expect(farOver.body.code).toBe("OVER_NOT_OPEN");

    // Upcoming over 2 is accepted!
    const over2 = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", authHeader)
      .send({ innings: 1, over: 2, bucket: "6-10" });
    expect(over2.status).toBe(201);
  });

  it("rejects duplicate and concurrent duplicate submissions with 409", async () => {
    const { pool, predictions } = createInMemoryPredictionPool({ id: "demo" }, [fan]);
    const app = createApp({ pool, auth: TEST_AUTH });
    const authHeader = `Bearer ${fanToken(fan)}`;

    const [r1, r2] = await Promise.all([
      request(app)
        .post("/api/matches/demo/predictions")
        .set("Authorization", authHeader)
        .send({ innings: 1, over: 1, bucket: "0-5" }),
      request(app)
        .post("/api/matches/demo/predictions")
        .set("Authorization", authHeader)
        .send({ innings: 1, over: 1, bucket: "11+" })
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(predictions).toHaveLength(1);
  });
});

describe("D. Scoring & E. Leaderboard", () => {
  const alice: TestUser = { id: "u-a", name: "Alice", email: "alice@example.com", role: "fan" };
  const bob: TestUser = { id: "u-b", name: "Bob", email: "bob@example.com", role: "fan" };
  const charlie: TestUser = { id: "u-c", name: "Charlie", email: "charlie@example.com", role: "fan" };

  it("includes extras, ignores illegal balls for over completion, scores once, and ranks with tie-breakers", async () => {
    const { pool, predictions } = createInMemoryPredictionPool({ id: "demo" }, [alice, bob, charlie]);
    const app = createApp({ pool, auth: TEST_AUTH });

    // Empty leaderboard when no predictions exist.
    const emptyLb = await request(app).get("/api/matches/demo/leaderboard");
    expect(emptyLb.status).toBe(200);
    expect(emptyLb.body.leaderboard).toEqual([]);

    // Submit over 1 predictions: Alice=6-10, Bob=11+, Charlie=0-5
    await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken(alice)}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken(bob)}`)
      .send({ innings: 1, over: 1, bucket: "11+" });
    await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken(charlie)}`)
      .send({ innings: 1, over: 1, bucket: "0-5" });

    // Unscored predictions earn 0 points.
    const beforeScore = await getLeaderboard(pool, "demo");
    expect(beforeScore.every((e) => e.total_points === 0)).toBe(true);

    // 5 legal balls of 1 run (= 5) + 1 illegal wide (= 1) => 6 total runs, over NOT complete yet.
    for (let i = 0; i < 5; i++) {
      await commitNextBall(pool, "demo", {
        deliveryOverride: { batRuns: 1, extras: 0, extraType: null, totalRuns: 1, isWicket: false, wicketType: null, legal: true }
      });
    }
    await commitNextBall(pool, "demo", {
      deliveryOverride: { batRuns: 0, extras: 1, extraType: "wide", totalRuns: 1, isWicket: false, wicketType: null, legal: false }
    });
    expect(predictions.every((p) => p.scored_at === null)).toBe(true);

    // 6th legal ball of 1 run => total_runs = 7 ("6-10").
    // Scores: Alice=10 (exact), Bob=3 (adjacent), Charlie=3 (adjacent).
    await commitNextBall(pool, "demo", {
      deliveryOverride: { batRuns: 1, extras: 0, extraType: null, totalRuns: 1, isWicket: false, wicketType: null, legal: true }
    });

    expect(predictions.every((p) => p.scored_at !== null)).toBe(true);

    // Idempotency: reconcile again should score 0 additional rows.
    const reconciledAgain = await reconcileUnscoredOvers(pool, "demo");
    expect(reconciledAgain).toBe(0);

    const lbRes = await request(app).get("/api/matches/demo/leaderboard");
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard).toEqual([
      {
        rank: 1,
        user_id: "u-a",
        name: "Alice",
        total_points: 10,
        correct_predictions: 1,
        total_predictions: 1
      },
      {
        rank: 2,
        user_id: "u-b",
        name: "Bob",
        total_points: 3,
        correct_predictions: 0,
        total_predictions: 1
      },
      {
        rank: 3,
        user_id: "u-c",
        name: "Charlie",
        total_points: 3,
        correct_predictions: 0,
        total_predictions: 1
      }
    ]);
  });

  it("scores a partial innings-ending over when the 10th wicket falls early", async () => {
    const { pool, predictions } = createInMemoryPredictionPool(
      { id: "demo", wickets: 9, balls_bowled: 6, current_innings: 1, last_seq: 6 },
      [alice]
    );
    const app = createApp({ pool, auth: TEST_AUTH });

    // Upcoming over is 2.
    const submitRes = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${fanToken(alice)}`)
      .send({ innings: 1, over: 2, bucket: "0-5" });
    expect(submitRes.status).toBe(201);

    // Ball 1 of over 2: 2 runs.
    await commitNextBall(pool, "demo", {
      deliveryOverride: { batRuns: 2, extras: 0, extraType: null, totalRuns: 2, isWicket: false, wicketType: null, legal: true }
    });
    expect(predictions[0]?.scored_at).toBeNull();

    // Ball 2 of over 2: 10th wicket falls! Partial over ends with 2 runs => bucket "0-5" => 10 pts.
    await commitNextBall(pool, "demo", {
      deliveryOverride: { batRuns: 0, extras: 0, extraType: null, totalRuns: 0, isWicket: true, wicketType: "bowled", legal: true }
    });
    expect(predictions[0]?.actual_runs).toBe(2);
    expect(predictions[0]?.actual_bucket).toBe("0-5");
    expect(predictions[0]?.points).toBe(10);
    expect(predictions[0]?.scored_at).not.toBeNull();
  });
});

describe("F. Realtime WebSocket leaderboard broadcast", () => {
  let server: http.Server | null = null;
  let hub: WsHub | null = null;

  afterEach(async () => {
    await hub?.close();
    hub = null;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it("broadcasts leaderboard updates to multiple clients while keeping ball message contract unchanged", async () => {
    const alice: TestUser = { id: "u-a", name: "Alice", email: "alice@example.com", role: "fan" };
    const { pool } = createInMemoryPredictionPool({ id: "demo" }, [alice]);

    server = http.createServer();
    hub = new WsHub({ server, pool, path: "/ws", heartbeatIntervalMs: 60000 });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    const c1 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const c2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const m1: Array<{ type: string; seq?: number; matchId?: string; leaderboard?: unknown[] }> = [];
    const m2: Array<{ type: string; seq?: number; matchId?: string; leaderboard?: unknown[] }> = [];
    c1.on("message", (d) => m1.push(JSON.parse(d.toString())));
    c2.on("message", (d) => m2.push(JSON.parse(d.toString())));

    await Promise.all([
      new Promise<void>((r) => c1.once("open", () => r())),
      new Promise<void>((r) => c2.once("open", () => r()))
    ]);
    await new Promise((r) => setTimeout(r, 30));

    const ball = await commitNextBall(pool, "demo", {
      deliveryOverride: { batRuns: 4, extras: 0, extraType: null, totalRuns: 4, isWicket: false, wicketType: null, legal: true },
      onBallCommitted: (b) => hub!.broadcastBall(b)
    });
    expect(ball.seq).toBe(1);

    const sampleLeaderboard = [
      { rank: 1, user_id: "u-a", name: "Alice", total_points: 10, correct_predictions: 1, total_predictions: 1 }
    ];
    hub.broadcastLeaderboard("demo", sampleLeaderboard);

    await new Promise((r) => setTimeout(r, 50));

    expect(m1[0]?.type).toBe("ball");
    expect(m1[0]?.seq).toBe(1);
    expect(m1[1]).toEqual({
      type: "leaderboard",
      matchId: "demo",
      leaderboard: sampleLeaderboard
    });
    expect(m2).toEqual(m1);

    c1.close();
    c2.close();
  });
});
