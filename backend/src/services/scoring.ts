export interface DeliveryPosition {
  over: number; // 1-based over number
  ball: number; // 1-based ball number within the over
  legalBallsAfter: number;
}

export interface ScoreboardSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  oversValue: number;
  runRate: number;
}

/**
 * Formats legal deliveries into cricket over notation (e.g. 51 -> "8.3", not 8.5).
 */
export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInOver = safeBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

export function calculateOversValue(legalBalls: number): number {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  return Math.floor(safeBalls / 6) + (safeBalls % 6) / 10;
}

export function calculateRunRate(totalRuns: number, legalBalls: number): number {
  if (legalBalls <= 0) {
    return 0;
  }
  return Number(((totalRuns * 6) / legalBalls).toFixed(2));
}

/**
 * Computes 1-based (over, ball) position for the next delivery.
 * Illegal deliveries (wide / no-ball) stay in the current over position and do not increment legalBalls.
 */
export function computeDeliveryPosition(legalBallsBefore: number, isLegal: boolean): DeliveryPosition {
  const safeBefore = Math.max(0, Math.floor(legalBallsBefore));
  const over = Math.floor(safeBefore / 6) + 1;
  const ball = (safeBefore % 6) + 1;
  const legalBallsAfter = safeBefore + (isLegal ? 1 : 0);
  return { over, ball, legalBallsAfter };
}

export function buildScoreboardSnapshot(
  runs: number,
  wickets: number,
  legalBalls: number
): ScoreboardSnapshot {
  return {
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    oversValue: calculateOversValue(legalBalls),
    runRate: calculateRunRate(runs, legalBalls)
  };
}
