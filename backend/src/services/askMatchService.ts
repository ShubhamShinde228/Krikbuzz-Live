import type { DbPoolLike } from "../db/pool";
import { AppError } from "../middleware/errorHandler";
import type { AiProvider } from "./aiProvider";
import { type AskIntent, classifyAskIntent } from "./askIntentService";
import type { RateLimiter } from "./rateLimiter";
import { calculateRunRate, formatOvers } from "./scoring";

export const MAX_ASK_QUESTION_LENGTH = 300;
export const MISSING_DATA_ANSWER = "I cannot answer that from the available match data yet.";
export const UNSUPPORTED_QUESTION_ANSWER =
  "I can answer questions about the current score, top scorer, wickets, run rate, and overs completed.";

export interface AskMatchDependencies {
  aiProvider?: AiProvider;
  rateLimiter?: RateLimiter;
}

interface ActiveInningsRow {
  id: string;
  current_innings: number;
  batting_team: string | null;
}

interface InningsStatsRow {
  total_runs: string | number;
  wickets: string | number;
  legal_balls: string | number;
  ball_count: string | number;
}

interface TopScorerRow {
  batter: string;
  bat_runs: string | number;
}

export function validateAskQuestion(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AppError(400, "Question must be a string", "INVALID_QUESTION");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AppError(400, "Question cannot be empty", "EMPTY_QUESTION");
  }
  if (trimmed.length > MAX_ASK_QUESTION_LENGTH) {
    throw new AppError(
      400,
      `Question cannot exceed ${MAX_ASK_QUESTION_LENGTH} characters`,
      "QUESTION_TOO_LONG"
    );
  }
  return trimmed;
}

async function getActiveInningsStats(
  pool: Pick<DbPoolLike, "query">,
  matchId: string,
  innings: number
): Promise<InningsStatsRow> {
  const res = await pool.query<InningsStatsRow>(
    `
    SELECT
      COALESCE(SUM(total_runs), 0) AS total_runs,
      COALESCE(COUNT(*) FILTER (WHERE is_wicket = TRUE), 0) AS wickets,
      COALESCE(COUNT(*) FILTER (WHERE legal = TRUE), 0) AS legal_balls,
      COUNT(*) AS ball_count
    FROM balls
    WHERE match_id = $1 AND innings = $2;
    `,
    [matchId, innings]
  );

  return (
    res.rows[0] ?? {
      total_runs: 0,
      wickets: 0,
      legal_balls: 0,
      ball_count: 0
    }
  );
}

async function getTopScorer(
  pool: Pick<DbPoolLike, "query">,
  matchId: string,
  innings: number
): Promise<TopScorerRow | null> {
  // Always aggregate bat_runs (never extras) for batter totals.
  const res = await pool.query<TopScorerRow>(
    `
    SELECT batter, SUM(bat_runs) AS bat_runs
    FROM balls
    WHERE match_id = $1 AND innings = $2
    GROUP BY batter
    ORDER BY bat_runs DESC, batter ASC
    LIMIT 1;
    `,
    [matchId, innings]
  );

  return res.rows[0] ?? null;
}

function buildGroundedAnswer(
  intent: AskIntent,
  innings: number,
  battingTeam: string | null,
  stats: InningsStatsRow,
  topScorer: TopScorerRow | null
): string {
  const ballCount = Number(stats.ball_count);
  const totalRuns = Number(stats.total_runs);
  const wickets = Number(stats.wickets);
  const legalBalls = Number(stats.legal_balls);
  const overs = formatOvers(legalBalls);
  const runRate = calculateRunRate(totalRuns, legalBalls);
  const teamLabel = battingTeam ? `${battingTeam} ` : "";

  if (intent === "unsupported") {
    return UNSUPPORTED_QUESTION_ANSWER;
  }

  if (ballCount === 0) {
    return MISSING_DATA_ANSWER;
  }

  switch (intent) {
    case "current_score":
      return `In innings ${innings}, ${teamLabel}is ${totalRuns}/${wickets} in ${overs} overs (run rate ${runRate.toFixed(2)}).`;
    case "wickets":
      return `${wickets} wicket${wickets === 1 ? " has" : "s have"} fallen in innings ${innings}.`;
    case "overs_completed":
      return `${overs} overs have been completed in innings ${innings} (${legalBalls} legal deliveries).`;
    case "run_rate":
      if (legalBalls === 0) {
        return MISSING_DATA_ANSWER;
      }
      return `The current run rate in innings ${innings} is ${runRate.toFixed(2)} (${totalRuns} runs in ${overs} overs).`;
    case "top_scorer":
      if (!topScorer) {
        return MISSING_DATA_ANSWER;
      }
      return `The top scorer in innings ${innings} is ${topScorer.batter} with ${Number(topScorer.bat_runs)} runs.`;
  }
}

/**
 * Answers natural-language match questions strictly from parameterized PostgreSQL queries.
 * The LLM only classifies intent; every numerical value and player name comes from SQL.
 */
export async function answerMatchQuestion(
  pool: Pick<DbPoolLike, "query">,
  matchId: string,
  rawQuestion: unknown,
  rateLimitKey: string,
  deps: AskMatchDependencies = {}
): Promise<{ answer: string }> {
  const normalizedMatchId = matchId.trim();
  if (!normalizedMatchId || normalizedMatchId.length > 64) {
    throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
  }

  const question = validateAskQuestion(rawQuestion);

  if (deps.rateLimiter) {
    const rate = await deps.rateLimiter.consume(rateLimitKey);
    if (!rate.allowed) {
      throw new AppError(
        429,
        "Too many questions. Please wait before asking again.",
        "RATE_LIMITED",
        rate.retryAfterSeconds
      );
    }
  }

  const matchRes = await pool.query<ActiveInningsRow>(
    `
    SELECT id, current_innings, batting_team
    FROM matches
    WHERE id = $1
    LIMIT 1;
    `,
    [normalizedMatchId]
  );

  const match = matchRes.rows[0];
  if (!match) {
    throw new AppError(404, "Match not found", "MATCH_NOT_FOUND");
  }

  const intent = await classifyAskIntent(question, deps.aiProvider);
  if (intent === "unsupported") {
    return { answer: UNSUPPORTED_QUESTION_ANSWER };
  }

  const activeInnings = Number(match.current_innings);
  const stats = await getActiveInningsStats(pool, normalizedMatchId, activeInnings);
  const topScorer =
    intent === "top_scorer"
      ? await getTopScorer(pool, normalizedMatchId, activeInnings)
      : null;

  return {
    answer: buildGroundedAnswer(intent, activeInnings, match.batting_team, stats, topScorer)
  };
}
