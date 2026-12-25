import { Router, type NextFunction, type Request, type Response } from "express";
import type { DbPoolLike } from "../db/pool";

export interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  format: string;
  overs_limit: number;
  venue: string;
  status: string;
  batting_team: string | null;
  bowling_team: string | null;
  current_innings: number;
  runs: number;
  wickets: number;
  balls_bowled: number;
  target: number | null;
  result_summary: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export function createMatchesRouter(pool: Pick<DbPoolLike, "query">): Router {
  const router = Router();

  router.get("/", async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query<MatchRow>(`
        SELECT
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
          result_summary,
          created_at,
          updated_at
        FROM matches
        ORDER BY
          CASE status
            WHEN 'live' THEN 0
            WHEN 'scheduled' THEN 1
            WHEN 'completed' THEN 2
            ELSE 3
          END,
          created_at DESC
        LIMIT 100;
      `);

      res.status(200).json({ matches: result.rows });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
