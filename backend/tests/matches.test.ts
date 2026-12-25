import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import type { DbPoolLike } from "../src/db/pool";

describe("GET /api/matches", () => {
  it("returns 200 with matches including the demo match and computed overs/run_rate", async () => {
    const demoRow = {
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
      runs: 60,
      wickets: 2,
      balls_bowled: 51,
      last_seq: 52,
      target: null,
      result_summary: null,
      created_at: "2026-12-25T10:00:00.000Z",
      updated_at: "2026-12-25T10:00:00.000Z"
    };

    const pool: Pick<DbPoolLike, "query" | "connect"> = {
      query: vi.fn().mockResolvedValue({ rows: [demoRow], rowCount: 1 }),
      connect: vi.fn()
    };

    const app = createApp({ pool });
    const res = await request(app).get("/api/matches");

    expect(res.status).toBe(200);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0].id).toBe("demo");
    expect(res.body.matches[0].overs).toBe("8.3");
    expect(res.body.matches[0].run_rate).toBe(7.06);
  });

  it("returns generic 500 if database query fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const pool: Pick<DbPoolLike, "query" | "connect"> = {
      query: vi.fn().mockRejectedValue(new Error("relation \"matches\" does not exist")),
      connect: vi.fn()
    };

    const app = createApp({ pool });
    const res = await request(app).get("/api/matches");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: "Internal server error",
      code: "INTERNAL_SERVER_ERROR"
    });
    expect(res.text).not.toContain("relation");
  });
});
