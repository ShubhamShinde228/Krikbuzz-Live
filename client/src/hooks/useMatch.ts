import { useCallback, useState } from "react";
import { fetchMatches } from "../services/matchService";
import type { BallRecord } from "../types/ball";
import type { MatchSummary } from "../types/match";

export function useMatch(matchId: string) {
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadMatch = useCallback(async (): Promise<MatchSummary | null> => {
    try {
      setError(null);
      const res = await fetchMatches();
      const found = res.matches.find((m) => m.id === matchId) ?? res.matches[0] ?? null;
      setMatch(found);
      return found;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load match");
      return null;
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  const applyBallToMatch = useCallback((ball: BallRecord) => {
    setMatch((prev) => {
      if (!prev || prev.id !== ball.matchId) {
        return prev;
      }
      if (ball.seq <= prev.last_seq) {
        return prev;
      }
      return {
        ...prev,
        current_innings: ball.innings,
        runs: ball.scoreAfter.runs,
        wickets: ball.scoreAfter.wickets,
        balls_bowled: ball.scoreAfter.legalBalls,
        overs: ball.scoreAfter.overs,
        run_rate: ball.scoreAfter.runRate,
        last_seq: ball.seq,
        status: "live"
      };
    });
  }, []);

  return { match, loading, error, loadMatch, applyBallToMatch, setMatch };
}
