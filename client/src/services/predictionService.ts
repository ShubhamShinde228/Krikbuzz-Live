import type { LeaderboardEntry, PredictionBucket, PredictionRecord } from "../types/prediction";
import { apiRequest } from "./api";

export function submitPrediction(
  matchId: string,
  input: { innings: number; over: number; bucket: PredictionBucket },
  token: string
): Promise<{ prediction: PredictionRecord }> {
  return apiRequest(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    {
      method: "POST",
      body: JSON.stringify(input)
    },
    token
  );
}

export function fetchLeaderboard(
  matchId: string
): Promise<{ matchId: string; leaderboard: LeaderboardEntry[] }> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
}
