import { type AskMatchDependencies, answerMatchQuestion } from "../services/askMatchService";
import { getCommentariesSince } from "../services/commentaryService";
import { Router, type NextFunction, type Request, type Response } from "express";
import type { DbPoolLike } from "../db/pool";
import { requireAuth, requireRole } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import {
  DEFAULT_CHAT_HISTORY_LIMIT,
  MAX_CHAT_HISTORY_LIMIT,
  type SendChatDependencies,
  getChatHistory,
  sendChatMessage
} from "../services/chatService";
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
  chat?: SendChatDependencies;
  ask?: AskMatchDependencies;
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

function parseChatLimitQuery(raw: unknown): number {
  if (raw === undefined || raw === "") {
    return DEFAULT_CHAT_HISTORY_LIMIT;
  }
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    throw new AppError(
      400,
      `Query parameter 'limit' must be an integer between 1 and ${MAX_CHAT_HISTORY_LIMIT}`,
      "INVALID_LIMIT"
    );
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CHAT_HISTORY_LIMIT) {
    throw new AppError(
      400,
      `Query parameter 'limit' must be an integer between 1 and ${MAX_CHAT_HISTORY_LIMIT}`,
      "INVALID_LIMIT"
    );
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

  router.get("/:id/commentary", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = req.params.id?.trim() ?? "";
      if (!matchId || matchId.length > 64) {
        throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
      }

      const since = parseSinceQuery(req.query.since);
      const commentaries = await getCommentariesSince(pool, matchId, since);
      res.status(200).json({ matchId, since, commentaries });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/ask", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = req.params.id?.trim() ?? "";
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rateLimitKey = req.user?.id ?? req.ip ?? "anonymous";

      const result = await answerMatchQuestion(pool, matchId, body.question, rateLimitKey, options.ask);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/chat", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = req.params.id?.trim() ?? "";
      if (!matchId || matchId.length > 64) {
        throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
      }

      const limit = parseChatLimitQuery(req.query.limit);
      const messages = await getChatHistory(pool, matchId, limit);
      res.status(200).json({ matchId, messages });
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

    if (options.chat) {
      const chatDeps = options.chat;
      router.post(
        "/:id/chat",
        requireAuth(options.jwtSecret),
        requireRole("fan"),
        async (req: Request, res: Response, next: NextFunction) => {
          try {
            const matchId = req.params.id?.trim() ?? "";
            const body = (req.body ?? {}) as Record<string, unknown>;
            // Never accept user_id, name, or role from request body; always derive from verified JWT.
            const message = await sendChatMessage(
              pool,
              {
                matchId,
                userId: req.user!.id,
                userName: req.user!.name,
                text: body.text
              },
              chatDeps
            );
            res.status(201).json({ message });
          } catch (error) {
            next(error);
          }
        }
      );
    }
  }

  return router;
}

