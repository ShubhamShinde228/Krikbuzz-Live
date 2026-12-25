import type { BallRecord, CommentaryEntry } from "../types/ball";
import type { MatchesResponse } from "../types/match";
import { apiRequest } from "./api";

export function fetchMatches(): Promise<MatchesResponse> {
  return apiRequest<MatchesResponse>("/api/matches");
}

export function fetchBallsSince(
  matchId: string,
  since: number
): Promise<{ matchId: string; since: number; balls: BallRecord[] }> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${Math.max(0, since)}`);
}

export function fetchCommentariesSince(
  matchId: string,
  since: number
): Promise<{ matchId: string; since: number; commentaries: CommentaryEntry[] }> {
  return apiRequest(
    `/api/matches/${encodeURIComponent(matchId)}/commentary?since=${Math.max(0, since)}`
  );
}

export function simulateNextBall(matchId: string, token: string): Promise<{ ball: BallRecord }> {
  return apiRequest(
    `/api/matches/${encodeURIComponent(matchId)}/simulate`,
    { method: "POST" },
    token
  );
}
