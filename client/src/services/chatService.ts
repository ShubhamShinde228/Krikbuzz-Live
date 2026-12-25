import type { ChatMessage } from "../types/chat";
import { apiRequest } from "./api";

export function fetchChatHistory(
  matchId: string,
  limit = 50
): Promise<{ matchId: string; messages: ChatMessage[] }> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat?limit=${limit}`);
}

export function postChatMessage(
  matchId: string,
  text: string,
  token: string
): Promise<{ message: ChatMessage }> {
  return apiRequest(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    {
      method: "POST",
      body: JSON.stringify({ text })
    },
    token
  );
}
