import { Router, type NextFunction, type Request, type Response } from "express";
import type { DbPoolLike } from "../db/pool";
import { requireAuth, requireRole } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import {
  type BallEventListener,
  type MatchRow,
  type OverCompletedListener,
  commitNextBall,
  getBallsSince
} from "../services/matchService";
import { getLeaderboard, submitPrediction } from "../services/predictionService";
import { calculateRunRate, formatOvers } from "../services/scoring";

export interface MatchesRouterOptions {
  jwtSecret?: string;
  onBallCommitted?: BallEventListener;
  onOverCompleted?: OverCompletedListener;
}

function parseSinceQuery(raw: unknown): number {
  if (raw === undefined || raw === "") {
    return 0;
  }
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    throw new AppError(400, "Query parameter 'since' must be a non-negative integer", "INVALID_SINCE");
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AppError(400, "Query parameter 'since' must be a non-negative integer", "INVALID_SINCE");
  }
  return value;
}

export function createMatchesRouter(
  pool: Pick<DbPoolLike, "query" | "connect">,
  options: MatchesRouterOptions = {}
): Router {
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
          last_seq,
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

      const matches = result.rows.map((row) => ({
        ...row,
        overs: formatOvers(row.balls_bowled),
        run_rate: calculateRunRate(row.runs, row.balls_bowled)
      }));

      res.status(200).json({ matches });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/balls", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = req.params.id?.trim() ?? "";
      if (!matchId || matchId.length > 64) {
        throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
      }

      const since = parseSinceQuery(req.query.since);
      const balls = await getBallsSince(pool, matchId, since);
      res.status(200).json({ matchId, since, balls });
    } catch (error) {
      next(error);
    }
  });

  if (options.jwtSecret) {
    router.post(
      "/:id/simulate",
      requireAuth(options.jwtSecret),
      requireRole("admin"),
      async (req: Request, res: Response, next: NextFunction) => {
        try {
          const matchId = req.params.id?.trim() ?? "";
          if (!matchId || matchId.length > 64) {
            throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
          }

          const ball = await commitNextBall(pool, matchId, {
            onBallCommitted: options.onBallCommitted,
            onOverCompleted: options.onOverCompleted
          });
          res.status(201).json({ ball });
        } catch (error) {
          next(error);
        }
      }
    );
  }

  router.get("/:id/leaderboard", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = req.params.id?.trim() ?? "";
      if (!matchId || matchId.length > 64) {
        throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
      }

      const leaderboard = await getLeaderboard(pool, matchId);
      res.status(200).json({ matchId, leaderboard });
    } catch (error) {
      next(error);
    }
  });

  if (options.jwtSecret) {
    router.post(
      "/:id/predictions",
      requireAuth(options.jwtSecret),
      requireRole("fan"),
      async (req: Request, res: Response, next: NextFunction) => {
        try {
          const matchId = req.params.id?.trim() ?? "";
          const body = (req.body ?? {}) as Record<string, unknown>;
          const userId = req.user!.id;

          const prediction = await submitPrediction(pool, {
            matchId,
            userId,
            innings: body.innings,
            over: body.over,
            bucket: body.bucket
          });

          res.status(201).json({ prediction });
        } catch (error) {
          next(error);
        }
      }
    );
  }

  return router;
}
