import type { PoolClient } from "pg";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import type { AuthOptions } from "../src/services/authService";
import { signAccessToken } from "../src/services/authService";
import {
  type BallRow,
  type MatchRow,
  commitNextBall
} from "../src/services/matchService";
import {
  calculateRunRate,
  computeDeliveryPosition,
  formatOvers
} from "../src/services/scoring";
import { BallSimulator } from "../src/simulator/ballSimulator";

const TEST_AUTH: AuthOptions = {
  jwtSecret: "test-only-jwt-secret-that-is-at-least-32-chars",
  jwtExpiresIn: "1h",
  bcryptRounds: 4
};

function createInMemoryMatchPool(initialMatch?: Partial<MatchRow>) {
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

  const balls: BallRow[] = [];
  const events: string[] = [];

  const runQuery = async (sql: string, params: unknown[] = []) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      events.push(sql);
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
          venue: "M. Chinnaswamy Stadium, Bengaluru",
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

    if (sql.includes("FROM balls") && sql.includes("seq > $2")) {
      const matchId = String(params[0]);
      const since = Number(params[1]);
      const filtered = balls
        .filter((b) => b.match_id === matchId && b.seq > since)
        .sort((a, b) => a.seq - b.seq);
      return { rows: filtered, rowCount: filtered.length };
    }

    return { rows: [], rowCount: 0 };
  };

  const client = {
    query: vi.fn(runQuery),
    release: vi.fn()
  };

  const pool = {
    query: vi.fn(runQuery),
    connect: vi.fn(async () => client as unknown as PoolClient)
  };

  return { pool, balls, events, getMatch: () => match };
}

describe("Cricket scoring utilities", () => {
  it("formats overs in cricket notation (8 overs 3 balls => 8.3, not 8.5)", () => {
    expect(formatOvers(0)).toBe("0.0");
    expect(formatOvers(5)).toBe("0.5");
    expect(formatOvers(6)).toBe("1.0");
    expect(formatOvers(51)).toBe("8.3");
  });

  it("calculates run rate safely including zero legal balls", () => {
    expect(calculateRunRate(10, 0)).toBe(0);
    expect(calculateRunRate(60, 51)).toBe(7.06);
    expect(calculateRunRate(36, 24)).toBe(9);
  });

  it("uses 1-based overs and does not advance legal balls on wides/no-balls", () => {
    expect(computeDeliveryPosition(0, true)).toEqual({ over: 1, ball: 1, legalBallsAfter: 1 });
    expect(computeDeliveryPosition(5, true)).toEqual({ over: 1, ball: 6, legalBallsAfter: 6 });
    expect(computeDeliveryPosition(6, true)).toEqual({ over: 2, ball: 1, legalBallsAfter: 7 });
    expect(computeDeliveryPosition(8, false)).toEqual({ over: 2, ball: 3, legalBallsAfter: 8 });
  });
});

describe("Transactional commitNextBall", () => {
  it("auto-creates demo match, allocates monotonic seq, and emits ONLY after COMMIT", async () => {
    const { pool, events } = createInMemoryMatchPool();
    const order: string[] = [];

    const ball = await commitNextBall(pool, "demo", {
      deliveryOverride: {
        batRuns: 4,
        extras: 0,
        extraType: null,
        totalRuns: 4,
        isWicket: false,
        wicketType: null,
        legal: true
      },
      onBallCommitted: () => {
        order.push(`emitted-after:${events[events.length - 1]}`);
      }
    });

    expect(ball.seq).toBe(1);
    expect(ball.innings).toBe(1);
    expect(ball.over).toBe(1);
    expect(ball.ball).toBe(1);
    expect(ball.totalRuns).toBe(4);
    expect(ball.legal).toBe(true);
    expect(ball.scoreAfter.overs).toBe("0.1");
    expect(order).toEqual(["emitted-after:COMMIT"]);
  });

  it("handles illegal extras without advancing over or ball number", async () => {
    const { pool } = createInMemoryMatchPool({ id: "demo" });

    const b1 = await commitNextBall(pool, "demo", {
      deliveryOverride: {
        batRuns: 2,
        extras: 0,
        extraType: null,
        totalRuns: 2,
        isWicket: false,
        wicketType: null,
        legal: true
      }
    });
    const wide = await commitNextBall(pool, "demo", {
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
    const b2 = await commitNextBall(pool, "demo", {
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

    expect([b1.seq, wide.seq, b2.seq]).toEqual([1, 2, 3]);
    expect(wide.legal).toBe(false);
    expect(wide.scoreAfter.overs).toBe("0.1");
    expect(wide.scoreAfter.runs).toBe(3);
    expect(b2.over).toBe(1);
    expect(b2.ball).toBe(2);
    expect(b2.scoreAfter.overs).toBe("0.2");
    expect(b2.scoreAfter.runs).toBe(4);
  });

  it("transitions to a new innings without resetting sequence number", async () => {
    const { pool, getMatch } = createInMemoryMatchPool({
      id: "demo",
      overs_limit: 1,
      current_innings: 1,
      runs: 14,
      wickets: 2,
      balls_bowled: 6, // Innings 1 complete
      last_seq: 6,
      batting_team: "India",
      bowling_team: "Australia"
    });

    const next = await commitNextBall(pool, "demo", {
      deliveryOverride: {
        batRuns: 6,
        extras: 0,
        extraType: null,
        totalRuns: 6,
        isWicket: false,
        wicketType: null,
        legal: true
      }
    });

    expect(next.seq).toBe(7); // NEVER reset
    expect(next.innings).toBe(2);
    expect(next.over).toBe(1);
    expect(next.ball).toBe(1);
    expect(next.scoreAfter.runs).toBe(6);
    expect(next.scoreAfter.wickets).toBe(0);
    expect(next.scoreAfter.overs).toBe("0.1");
    expect(getMatch()?.batting_team).toBe("Australia");
    expect(getMatch()?.bowling_team).toBe("India");
    expect(getMatch()?.target).toBe(15);
  });
});

describe("GET /api/matches/:id/balls and POST /api/matches/:id/simulate", () => {
  it("returns balls with seq > since in ascending order and rejects invalid since", async () => {
    const { pool } = createInMemoryMatchPool({ id: "demo" });
    const app = createApp({ pool, auth: TEST_AUTH });

    for (let i = 0; i < 3; i++) {
      await commitNextBall(pool, "demo", {
        deliveryOverride: {
          batRuns: i,
          extras: 0,
          extraType: null,
          totalRuns: i,
          isWicket: false,
          wicketType: null,
          legal: true
        }
      });
    }

    const res = await request(app).get("/api/matches/demo/balls?since=1");
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([2, 3]);

    const badSince = await request(app).get("/api/matches/demo/balls?since=-5");
    expect(badSince.status).toBe(400);
    expect(badSince.body.code).toBe("INVALID_SINCE");
  });

  it("restricts POST /api/matches/:id/simulate strictly to admins", async () => {
    const { pool } = createInMemoryMatchPool({ id: "demo" });
    const app = createApp({ pool, auth: TEST_AUTH });

    const unauth = await request(app).post("/api/matches/demo/simulate");
    expect(unauth.status).toBe(401);

    const fanToken = signAccessToken(
      { id: "fan-1", name: "Fan", email: "fan@example.com", role: "fan" },
      TEST_AUTH.jwtSecret,
      "1h"
    );
    const fanRes = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${fanToken}`);
    expect(fanRes.status).toBe(403);

    const adminToken = signAccessToken(
      { id: "admin-1", name: "Admin", email: "admin@example.com", role: "admin" },
      TEST_AUTH.jwtSecret,
      "1h"
    );
    const adminRes = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(201);
    expect(adminRes.body.ball.seq).toBe(1);
    expect(adminRes.body.ball.matchId).toBe("demo");
  });
});

describe("BallSimulator concurrency and timer safety", () => {
  it("prevents duplicate timers and overlapping in-flight ticks", async () => {
    let resolveTx!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const blockingClient = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FOR UPDATE")) {
          markStarted();
          await new Promise<void>((resolve) => {
            resolveTx = resolve;
          });
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn()
    };
    const pool = { connect: vi.fn(async () => blockingClient as unknown as PoolClient) };
    const sim = new BallSimulator({ pool, matchId: "demo", intervalMs: 5000 });

    sim.start();
    sim.start(); // Should be a no-op
    expect(sim.isRunning()).toBe(true);

    const firstTick = sim.tick();
    await started;
    const overlappingTick = await sim.tick();
    expect(overlappingTick).toBeNull();

    resolveTx();
    await firstTick;
    expect(sim.isBusy()).toBe(false);
    sim.stop();
    expect(sim.isRunning()).toBe(false);
  });
});
