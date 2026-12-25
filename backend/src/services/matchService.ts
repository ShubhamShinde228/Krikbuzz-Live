import type { PoolClient } from "pg";
import { enqueueCommentaryJobInTx } from "./commentaryService";
import { type OverCompletedEvent, scoreCompletedOverInTx } from "./predictionService";
import { type DbPoolLike, withTransaction } from "../db/pool";
import { AppError } from "../middleware/errorHandler";
import {
  type ScoreboardSnapshot,
  buildScoreboardSnapshot,
  computeDeliveryPosition
} from "./scoring";

export type ExtraType = "wide" | "no_ball" | "bye" | "leg_bye" | "penalty" | null;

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
  last_seq: number;
  target: number | null;
  result_summary: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface BallRow {
  id: string | number;
  match_id: string;
  seq: number;
  innings: number;
  over_number: number;
  ball_number: number;
  batter: string;
  non_striker_name?: string;
  bowler: string;
  bat_runs: number;
  extras: number;
  extra_type: ExtraType;
  total_runs: number;
  is_wicket: boolean;
  wicket_type: string | null;
  legal: boolean;
  total_score_after: number;
  wickets_after: number;
  legal_balls_after: number;
  commentary: string | null;
  created_at: string | Date;
}

export interface BallRecord {
  id: string;
  matchId: string;
  seq: number;
  innings: number;
  over: number; // 1-based
  ball: number; // 1-based
  batter: string;
  nonStriker: string;
  bowler: string;
  batRuns: number;
  extras: number;
  extraType: ExtraType;
  totalRuns: number;
  isWicket: boolean;
  wicketType: string | null;
  legal: boolean;
  commentary: string | null;
  scoreAfter: ScoreboardSnapshot;
  createdAt: string;
}

export interface GeneratedDelivery {
  batRuns: number;
  extras: number;
  extraType: ExtraType;
  totalRuns: number;
  isWicket: boolean;
  wicketType: string | null;
  legal: boolean;
}

export type BallEventListener = (ball: BallRecord) => void;
export type OverCompletedListener = (event: OverCompletedEvent) => void | Promise<void>;

export interface CommitBallOptions {
  rng?: () => number;
  deliveryOverride?: GeneratedDelivery;
  onBallCommitted?: BallEventListener;
  onOverCompleted?: OverCompletedListener;
}

const BATTERS_BY_TEAM: Record<string, string[]> = {
  India: [
    "R. Sharma",
    "Y. Jaiswal",
    "V. Kohli",
    "S. Yadav",
    "R. Pant",
    "H. Pandya",
    "R. Jadeja"
  ],
  Australia: [
    "T. Head",
    "M. Marsh",
    "S. Smith",
    "G. Maxwell",
    "M. Stoinis",
    "J. Inglis",
    "P. Cummins"
  ]
};

const BOWLERS_BY_TEAM: Record<string, string[]> = {
  Australia: ["M. Starc", "P. Cummins", "J. Hazlewood", "A. Zampa", "G. Maxwell"],
  India: ["J. Bumrah", "A. Singh", "M. Siraj", "K. Yadav", "H. Pandya"]
};

const WICKET_TYPES = ["bowled", "caught", "lbw", "run_out"];

export function mapBallRow(row: BallRow): BallRecord {
  const createdAt =
    row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  return {
    id: String(row.id),
    matchId: row.match_id,
    seq: Number(row.seq),
    innings: Number(row.innings),
    over: Number(row.over_number),
    ball: Number(row.ball_number),
    batter: row.batter,
    nonStriker: row.non_striker_name ?? "",
    bowler: row.bowler,
    batRuns: Number(row.bat_runs),
    extras: Number(row.extras),
    extraType: row.extra_type ?? null,
    totalRuns: Number(row.total_runs),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type ?? null,
    legal: Boolean(row.legal),
    commentary: row.commentary ?? null,
    scoreAfter: buildScoreboardSnapshot(
      Number(row.total_score_after),
      Number(row.wickets_after),
      Number(row.legal_balls_after)
    ),
    createdAt
  };
}

/**
 * Generates a realistic cricket delivery using an injectable RNG for deterministic tests.
 */
export function generateNextDelivery(rng: () => number = Math.random): GeneratedDelivery {
  const roll = rng();

  if (roll < 0.28) {
    return { batRuns: 0, extras: 0, extraType: null, totalRuns: 0, isWicket: false, wicketType: null, legal: true };
  }
  if (roll < 0.56) {
    return { batRuns: 1, extras: 0, extraType: null, totalRuns: 1, isWicket: false, wicketType: null, legal: true };
  }
  if (roll < 0.68) {
    return { batRuns: 2, extras: 0, extraType: null, totalRuns: 2, isWicket: false, wicketType: null, legal: true };
  }
  if (roll < 0.71) {
    return { batRuns: 3, extras: 0, extraType: null, totalRuns: 3, isWicket: false, wicketType: null, legal: true };
  }
  if (roll < 0.82) {
    return { batRuns: 4, extras: 0, extraType: null, totalRuns: 4, isWicket: false, wicketType: null, legal: true };
  }
  if (roll < 0.88) {
    return { batRuns: 6, extras: 0, extraType: null, totalRuns: 6, isWicket: false, wicketType: null, legal: true };
  }
  if (roll < 0.92) {
    return { batRuns: 0, extras: 1, extraType: "wide", totalRuns: 1, isWicket: false, wicketType: null, legal: false };
  }
  if (roll < 0.94) {
    return { batRuns: 0, extras: 1, extraType: "no_ball", totalRuns: 1, isWicket: false, wicketType: null, legal: false };
  }
  if (roll < 0.96) {
    return { batRuns: 0, extras: 1, extraType: "leg_bye", totalRuns: 1, isWicket: false, wicketType: null, legal: true };
  }

  const wicketIndex = Math.min(
    WICKET_TYPES.length - 1,
    Math.floor(rng() * WICKET_TYPES.length)
  );
  return {
    batRuns: 0,
    extras: 0,
    extraType: null,
    totalRuns: 0,
    isWicket: true,
    wicketType: WICKET_TYPES[wicketIndex] ?? "bowled",
    legal: true
  };
}

function pickBatter(team: string, wickets: number): string {
  const roster = BATTERS_BY_TEAM[team] ?? ["Batter 1", "Batter 2", "Batter 3", "Batter 4"];
  return roster[wickets % roster.length] ?? "Batter 1";
}

function pickNonStriker(team: string, wickets: number): string {
  const roster = BATTERS_BY_TEAM[team] ?? ["Batter 1", "Batter 2", "Batter 3", "Batter 4"];
  return roster[(wickets + 1) % roster.length] ?? "Batter 2";
}

function pickBowler(team: string, over: number): string {
  const roster = BOWLERS_BY_TEAM[team] ?? ["Bowler 1", "Bowler 2", "Bowler 3", "Bowler 4"];
  return roster[(over - 1) % roster.length] ?? "Bowler 1";
}

async function ensureDemoMatchExists(client: PoolClient): Promise<void> {
  await client.query(
    `
    INSERT INTO matches (
      id, title, team_a, team_b, format, overs_limit, venue, status,
      batting_team, bowling_team, current_innings, runs, wickets, balls_bowled, last_seq, target, result_summary
    )
    VALUES (
      'demo',
      'India vs Australia — Krikbuzz Demo T20',
      'India',
      'Australia',
      'T20',
      20,
      'M. Chinnaswamy Stadium, Bengaluru',
      'live',
      'India',
      'Australia',
      1,
      0,
      0,
      0,
      0,
      NULL,
      NULL
    )
    ON CONFLICT (id) DO NOTHING;
    `
  );
}

/**
 * Transactionally allocates the next monotonically increasing sequence number using the match row
 * (SELECT ... FOR UPDATE), updates match totals, inserts the ball, and commits BEFORE notifying listeners.
 */
export async function commitNextBall(
  pool: Pick<DbPoolLike, "connect">,
  matchId: string,
  options: CommitBallOptions = {}
): Promise<BallRecord> {
  const normalizedMatchId = matchId.trim();
  if (!normalizedMatchId || normalizedMatchId.length > 64) {
    throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
  }

  const { committedBall, overCompleted } = await withTransaction(pool, async (client) => {
    if (normalizedMatchId === "demo") {
      await ensureDemoMatchExists(client);
    }

    const matchRes = await client.query<MatchRow>(
      `
      SELECT
        id, title, team_a, team_b, format, overs_limit, venue, status,
        batting_team, bowling_team, current_innings, runs, wickets, balls_bowled,
        last_seq, target, result_summary, created_at, updated_at
      FROM matches
      WHERE id = $1
      FOR UPDATE;
      `,
      [normalizedMatchId]
    );

    const match = matchRes.rows[0];
    if (!match) {
      throw new AppError(404, "Match not found", "MATCH_NOT_FOUND");
    }

    const maxBalls = match.overs_limit * 6;
    let innings = match.current_innings;
    let runsBefore = match.runs;
    let wicketsBefore = match.wickets;
    let legalBallsBefore = match.balls_bowled;
    let battingTeam = match.batting_team ?? match.team_a;
    let bowlingTeam = match.bowling_team ?? match.team_b;
    let target = match.target;

    // Transition seamlessly to the next simulated innings without resetting last_seq.
    if (wicketsBefore >= 10 || legalBallsBefore >= maxBalls) {
      const completedInningsRuns = runsBefore;
      innings = innings + 1;
      const previousBatting = battingTeam;
      battingTeam = bowlingTeam;
      bowlingTeam = previousBatting;
      target = innings % 2 === 0 ? completedInningsRuns + 1 : null;
      runsBefore = 0;
      wicketsBefore = 0;
      legalBallsBefore = 0;
    }

    const nextSeq = match.last_seq + 1;
    const delivery = options.deliveryOverride ?? generateNextDelivery(options.rng);
    const totalRuns = delivery.batRuns + delivery.extras;
    const position = computeDeliveryPosition(legalBallsBefore, delivery.legal);

    const runsAfter = runsBefore + totalRuns;
    const wicketsAfter = Math.min(10, wicketsBefore + (delivery.isWicket ? 1 : 0));
    const legalBallsAfter = position.legalBallsAfter;

    const batter = pickBatter(battingTeam, wicketsBefore);
    const nonStriker = pickNonStriker(battingTeam, wicketsBefore);
    const bowler = pickBowler(bowlingTeam, position.over);

    await client.query(
      `
      UPDATE matches
      SET
        status = 'live',
        batting_team = $2,
        bowling_team = $3,
        current_innings = $4,
        runs = $5,
        wickets = $6,
        balls_bowled = $7,
        last_seq = $8,
        target = $9,
        updated_at = NOW()
      WHERE id = $1;
      `,
      [
        normalizedMatchId,
        battingTeam,
        bowlingTeam,
        innings,
        runsAfter,
        wicketsAfter,
        legalBallsAfter,
        nextSeq,
        target
      ]
    );

    const insertRes = await client.query<BallRow>(
      `
      INSERT INTO balls (
        match_id, seq, innings, over_number, ball_number,
        batter, non_striker_name, bowler,
        bat_runs, extras, extra_type, total_runs,
        is_wicket, wicket_type, legal,
        total_score_after, wickets_after, legal_balls_after,
        commentary
      )
      VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14, $15,
        $16, $17, $18,
        $19
      )
      RETURNING
        id, match_id, seq, innings, over_number, ball_number,
        batter, non_striker_name, bowler,
        bat_runs, extras, extra_type, total_runs,
        is_wicket, wicket_type, legal,
        total_score_after, wickets_after, legal_balls_after,
        commentary, created_at;
      `,
      [
        normalizedMatchId,
        nextSeq,
        innings,
        position.over,
        position.ball,
        batter,
        nonStriker,
        bowler,
        delivery.batRuns,
        delivery.extras,
        delivery.extraType,
        totalRuns,
        delivery.isWicket,
        delivery.wicketType,
        delivery.legal,
        runsAfter,
        wicketsAfter,
        legalBallsAfter,
        null
      ]
    );

    const inserted = insertRes.rows[0];
    if (!inserted) {
      throw new AppError(500, "Failed to persist delivery", "BALL_PERSIST_FAILED");
    }

    await enqueueCommentaryJobInTx(client, normalizedMatchId, nextSeq);
    const ballRecord = mapBallRow(inserted);

    // Score predictions atomically within the same transaction when an over completes
    // (6 legal deliveries) OR when an innings ends early (partial innings-ending over policy).
    const completedRegularOver = delivery.legal && legalBallsAfter > 0 && legalBallsAfter % 6 === 0;
    const endedInnings = wicketsAfter >= 10 || legalBallsAfter >= maxBalls;
    let overCompletedEvent: OverCompletedEvent | null = null;

    if (completedRegularOver || endedInnings) {
      const scored = await scoreCompletedOverInTx(client, normalizedMatchId, innings, position.over);
      overCompletedEvent = {
        matchId: normalizedMatchId,
        innings,
        over: position.over,
        actualRuns: scored.actualRuns,
        actualBucket: scored.actualBucket,
        scoredCount: scored.scoredCount,
        partialInningsEnd: !completedRegularOver && endedInnings
      };
    }

    return { committedBall: ballRecord, overCompleted: overCompletedEvent };
  });

  // Never broadcast before DB commit. Listener errors must not block or fail delivery persistence.
  if (options.onBallCommitted) {
    try {
      options.onBallCommitted(committedBall);
    } catch (listenerError) {
      const message =
        listenerError instanceof Error ? listenerError.message : "Unknown listener error";
      console.error("[matchService] Post-commit listener failed:", message);
    }
  }

  if (overCompleted && options.onOverCompleted) {
    try {
      const maybePromise = options.onOverCompleted(overCompleted);
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch((err: unknown) => {
          const message = err instanceof Error ? err.message : "Unknown over listener error";
          console.error("[matchService] Async over-completed listener failed:", message);
        });
      }
    } catch (listenerError) {
      const message =
        listenerError instanceof Error ? listenerError.message : "Unknown over listener error";
      console.error("[matchService] Over-completed listener failed:", message);
    }
  }

  return committedBall;
}

export async function getBallsSince(
  pool: Pick<DbPoolLike, "query">,
  matchId: string,
  sinceSeq: number
): Promise<BallRecord[]> {
  if (!Number.isInteger(sinceSeq) || sinceSeq < 0) {
    throw new AppError(400, "Query parameter 'since' must be a non-negative integer", "INVALID_SINCE");
  }

  const result = await pool.query<BallRow>(
    `
    SELECT
      id, match_id, seq, innings, over_number, ball_number,
      batter, non_striker_name, bowler,
      bat_runs, extras, extra_type, total_runs,
      is_wicket, wicket_type, legal,
      total_score_after, wickets_after, legal_balls_after,
      commentary, created_at
    FROM balls
    WHERE match_id = $1 AND seq > $2
    ORDER BY seq ASC;
    `,
    [matchId, sinceSeq]
  );

  return result.rows.map(mapBallRow);
}
