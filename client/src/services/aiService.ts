import { apiRequest } from "./api";

export function askMatchQuestion(
  matchId: string,
  question: string
): Promise<{ answer: string }> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: "POST",
    body: JSON.stringify({ question })
  });
}
