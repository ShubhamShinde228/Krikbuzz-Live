import type { PoolClient } from "pg";
import { type DbPoolLike, withTransaction } from "../db/pool";
import { AppError } from "../middleware/errorHandler";

export const PREDICTION_BUCKETS = ["0-5", "6-10", "11+"] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];

export interface PredictionRow {
  id: string | number;
  match_id: string;
  user_id: string;
  innings: number;
  over_number: number;
  bucket: PredictionBucket;
  actual_runs: number | null;
  actual_bucket: PredictionBucket | null;
  points: number | null;
  scored_at: string | Date | null;
  created_at: string | Date;
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  userId: string;
  innings: number;
  over: number; // 1-based
  bucket: PredictionBucket;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number | null;
  scoredAt: string | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  user_id: string;
  name: string;
  total_points: number;
  correct_predictions: number;
  total_predictions: number;
}

export interface SubmitPredictionInput {
  matchId: string;
  userId: string;
  innings: unknown;
  over: unknown;
  bucket: unknown;
}

export interface OverCompletedEvent {
  matchId: string;
  innings: number;
  over: number; // 1-based
  actualRuns: number;
  actualBucket: PredictionBucket;
  scoredCount: number;
  partialInningsEnd: boolean;
}

interface MatchLockRow {
  id: string;
  current_innings: number;
  balls_bowled: number;
  wickets: number;
  overs_limit: number;
  status: string;
}

export function isValidBucket(value: unknown): value is PredictionBucket {
  return typeof value === "string" && (PREDICTION_BUCKETS as readonly string[]).includes(value);
}

/**
 * Buckets total team runs (including extras) for an over:
 * 0-5 => "0-5", 6-10 => "6-10", 11+ => "11+".
 */
export function runsToBucket(totalRuns: number): PredictionBucket {
  if (totalRuns <= 5) {
    return "0-5";
  }
  if (totalRuns <= 10) {
    return "6-10";
  }
  return "11+";
}

/**
 * Scores a prediction against actual total runs in an over:
 * Exact bucket = 10 pts, adjacent bucket = 3 pts, otherwise = 0 pts.
 */
export function calculatePredictionPoints(
  predicted: PredictionBucket,
  actualRuns: number
): { actualBucket: PredictionBucket; points: 0 | 3 | 10 } {
  const actualBucket = runsToBucket(actualRuns);
  const predictedIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  const distance = Math.abs(predictedIdx - actualIdx);

  if (distance === 0) {
    return { actualBucket, points: 10 };
  }
  if (distance === 1) {
    return { actualBucket, points: 3 };
  }
  return { actualBucket, points: 0 };
}

function parsePositiveInt(raw: unknown, fieldName: string, code: string): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw new AppError(400, `${fieldName} must be a positive integer`, code);
  }
  return raw;
}

function mapPredictionRow(row: PredictionRow): PredictionRecord {
  const scoredAt =
    row.scored_at === null
      ? null
      : row.scored_at instanceof Date
        ? row.scored_at.toISOString()
        : String(row.scored_at);
  const createdAt =
    row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);

  return {
    id: String(row.id),
    matchId: row.match_id,
    userId: row.user_id,
    innings: Number(row.innings),
    over: Number(row.over_number),
    bucket: row.bucket,
    actualRuns: row.actual_runs === null ? null : Number(row.actual_runs),
    actualBucket: row.actual_bucket,
    points: row.points === null ? null : Number(row.points),
    scoredAt,
    createdAt
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

/**
 * Submits a prediction for the upcoming, not-yet-started over of the active innings.
 * Locks the matches row with SELECT ... FOR UPDATE — the exact same row lock used by
 * commitNextBall() — so a prediction cannot race past the first ball of an over.
 */
export async function submitPrediction(
  pool: Pick<DbPoolLike, "connect">,
  input: SubmitPredictionInput
): Promise<PredictionRecord> {
  const matchId = input.matchId.trim();
  if (!matchId || matchId.length > 64) {
    throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
  }

  const innings = parsePositiveInt(input.innings, "Innings", "INVALID_INNINGS");
  const over = parsePositiveInt(input.over, "Over", "INVALID_OVER");

  if (!isValidBucket(input.bucket)) {
    throw new AppError(400, "Bucket must be one of: '0-5', '6-10', '11+'", "INVALID_BUCKET");
  }
  const bucket = input.bucket;

  return withTransaction(pool, async (client) => {
    const matchRes = await client.query<MatchLockRow>(
      `
      SELECT id, current_innings, balls_bowled, wickets, overs_limit, status
      FROM matches
      WHERE id = $1
      FOR UPDATE;
      `,
      [matchId]
    );

    const match = matchRes.rows[0];
    if (!match) {
      throw new AppError(404, "Match not found", "MATCH_NOT_FOUND");
    }

    if (over > match.overs_limit) {
      throw new AppError(
        400,
        `Over must be between 1 and ${match.overs_limit}`,
        "INVALID_OVER"
      );
    }

    if (innings !== match.current_innings) {
      throw new AppError(
        409,
        "Predictions are only accepted for the active innings",
        "OVER_LOCKED"
      );
    }

    const maxBalls = match.overs_limit * 6;
    if (match.wickets >= 10 || match.balls_bowled >= maxBalls) {
      throw new AppError(
        409,
        "Active innings has ended; wait for the next innings to begin",
        "OVER_LOCKED"
      );
    }

    // 1-based current over based on completed legal deliveries.
    const currentOver = Math.floor(match.balls_bowled / 6) + 1;

    // Check if ANY ball (legal or illegal extra like a wide/no-ball) already started the target over.
    const overStartedRes = await client.query<{ exists: boolean }>(
      `
      SELECT EXISTS (
        SELECT 1
        FROM balls
        WHERE match_id = $1 AND innings = $2 AND over_number = $3
      ) AS exists;
      `,
      [matchId, innings, over]
    );
    if (overStartedRes.rows[0]?.exists) {
      throw new AppError(
        409,
        "This over has already started and predictions are locked",
        "OVER_LOCKED"
      );
    }

    // Determine if currentOver itself has already started (e.g., an illegal wide on ball 1).
    let currentOverStarted = match.balls_bowled % 6 > 0;
    if (!currentOverStarted && over > currentOver) {
      const currentStartedRes = await client.query<{ exists: boolean }>(
        `
        SELECT EXISTS (
          SELECT 1
          FROM balls
          WHERE match_id = $1 AND innings = $2 AND over_number = $3
        ) AS exists;
        `,
        [matchId, innings, currentOver]
      );
      currentOverStarted = Boolean(currentStartedRes.rows[0]?.exists);
    }

    const upcomingOver = currentOverStarted ? currentOver + 1 : currentOver;

    if (over < upcomingOver) {
      throw new AppError(
        409,
        "This over has already started or finished and predictions are locked",
        "OVER_LOCKED"
      );
    }

    if (over > upcomingOver) {
      throw new AppError(
        409,
        `Only the upcoming over (${upcomingOver}) is open for predictions`,
        "OVER_NOT_OPEN"
      );
    }

    try {
      const insertRes = await client.query<PredictionRow>(
        `
        INSERT INTO predictions (match_id, user_id, innings, over_number, bucket)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING
          id, match_id, user_id, innings, over_number, bucket,
          actual_runs, actual_bucket, points, scored_at, created_at;
        `,
        [matchId, input.userId, innings, over, bucket]
      );

      const row = insertRes.rows[0];
      if (!row) {
        throw new AppError(500, "Failed to save prediction", "PREDICTION_SAVE_FAILED");
      }

      return mapPredictionRow(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          409,
          "You have already submitted a prediction for this over",
          "DUPLICATE_PREDICTION"
        );
      }
      throw error;
    }
  });
}

/**
 * Idempotently scores all unscored predictions for a completed (or partial innings-ending) over.
 * Always sums total_runs (including extras) from persisted balls.
 */
export async function scoreCompletedOverInTx(
  client: PoolClient,
  matchId: string,
  innings: number,
  overNumber: number
): Promise<{ actualRuns: number; actualBucket: PredictionBucket; scoredCount: number }> {
  const runsRes = await client.query<{ total_runs: string | number }>(
    `
    SELECT COALESCE(SUM(total_runs), 0) AS total_runs
    FROM balls
    WHERE match_id = $1 AND innings = $2 AND over_number = $3;
    `,
    [matchId, innings, overNumber]
  );

  const actualRuns = Number(runsRes.rows[0]?.total_runs ?? 0);
  const actualBucket = runsToBucket(actualRuns);

  const pendingRes = await client.query<{ id: string | number; bucket: PredictionBucket }>(
    `
    SELECT id, bucket
    FROM predictions
    WHERE match_id = $1 AND innings = $2 AND over_number = $3 AND scored_at IS NULL
    FOR UPDATE;
    `,
    [matchId, innings, overNumber]
  );

  let scoredCount = 0;
  for (const row of pendingRes.rows) {
    const { points } = calculatePredictionPoints(row.bucket, actualRuns);
    const updateRes = await client.query(
      `
      UPDATE predictions
      SET
        actual_runs = $2,
        actual_bucket = $3,
        points = $4,
        scored_at = NOW()
      WHERE id = $1 AND scored_at IS NULL;
      `,
      [row.id, actualRuns, actualBucket, points]
    );
    scoredCount += updateRes.rowCount ?? 0;
  }

  return { actualRuns, actualBucket, scoredCount };
}

/**
 * Startup recovery: finds any completed overs (6 legal balls) or partial overs from earlier innings
 * that still have unscored predictions and scores them idempotently inside a transaction.
 */
export async function reconcileUnscoredOvers(
  pool: Pick<DbPoolLike, "connect">,
  matchId: string
): Promise<number> {
  return withTransaction(pool, async (client) => {
    const pendingOversRes = await client.query<{ innings: number; over_number: number }>(
      `
      SELECT DISTINCT p.innings, p.over_number
      FROM predictions p
      JOIN matches m ON m.id = p.match_id
      LEFT JOIN (
        SELECT match_id, innings, over_number,
               COUNT(*) FILTER (WHERE legal = TRUE) AS legal_count
        FROM balls
        WHERE match_id = $1
        GROUP BY match_id, innings, over_number
      ) b ON b.match_id = p.match_id
         AND b.innings = p.innings
         AND b.over_number = p.over_number
      WHERE p.match_id = $1
        AND p.scored_at IS NULL
        AND (
          COALESCE(b.legal_count, 0) >= 6
          OR p.innings < m.current_innings
        )
      ORDER BY p.innings ASC, p.over_number ASC;
      `,
      [matchId]
    );

    let totalScored = 0;
    for (const row of pendingOversRes.rows) {
      const result = await scoreCompletedOverInTx(
        client,
        matchId,
        Number(row.innings),
        Number(row.over_number)
      );
      totalScored += result.scoredCount;
    }

    return totalScored;
  });
}

/**
 * Retrieves match leaderboard strictly from persisted prediction scores.
 * Ordered by total_points DESC, correct_predictions DESC, name ASC.
 */
export async function getLeaderboard(
  pool: Pick<DbPoolLike, "query">,
  matchId: string
): Promise<LeaderboardEntry[]> {
  const normalizedMatchId = matchId.trim();
  if (!normalizedMatchId || normalizedMatchId.length > 64) {
    throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
  }

  const result = await pool.query<{
    user_id: string;
    name: string;
    total_points: string | number;
    correct_predictions: string | number;
    total_predictions: string | number;
  }>(
    `
    SELECT
      p.user_id,
      u.name,
      COALESCE(SUM(p.points) FILTER (WHERE p.scored_at IS NOT NULL), 0) AS total_points,
      COALESCE(COUNT(*) FILTER (WHERE p.scored_at IS NOT NULL AND p.points = 10), 0) AS correct_predictions,
      COUNT(*) AS total_predictions
    FROM predictions p
    JOIN users u ON u.id = p.user_id
    WHERE p.match_id = $1
    GROUP BY p.user_id, u.name
    ORDER BY total_points DESC, correct_predictions DESC, u.name ASC;
    `,
    [normalizedMatchId]
  );

  return result.rows.map((row, index) => ({
    rank: index + 1,
    user_id: row.user_id,
    name: row.name,
    total_points: Number(row.total_points),
    correct_predictions: Number(row.correct_predictions),
    total_predictions: Number(row.total_predictions)
  }));
}
