export type ExtraType = "wide" | "no_ball" | "bye" | "leg_bye" | "penalty" | null;

export interface ScoreboardSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  oversValue: number;
  runRate: number;
}

export interface BallRecord {
  id: string;
  matchId: string;
  seq: number;
  innings: number;
  over: number;
  ball: number;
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

export interface CommentaryEntry {
  matchId: string;
  seq: number;
  commentary: string;
  source: "ai" | "fallback";
  updatedAt?: string;
}
