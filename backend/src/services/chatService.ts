import { type DbPoolLike, withTransaction } from "../db/pool";
import { AppError } from "../middleware/errorHandler";
import type { ModerationService } from "./moderationService";
import type { RateLimiter } from "./rateLimiter";

export const MAX_CHAT_LENGTH = 500;
export const DEFAULT_CHAT_HISTORY_LIMIT = 50;
export const MAX_CHAT_HISTORY_LIMIT = 100;

export interface ChatMessage {
  id: string;
  match_id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: string;
}

export type ChatEventListener = (message: ChatMessage) => void;

export interface SendChatInput {
  matchId: string;
  userId: string;
  userName: string;
  text: unknown;
}

export interface SendChatDependencies {
  rateLimiter: RateLimiter;
  moderationService: ModerationService;
  onChatCommitted?: ChatEventListener;
}

const HTML_OR_SCRIPT_PATTERN = /<\s*\/?\s*[a-zA-Z][^>]*>|javascript\s*:|on[a-z]+\s*=/i;

export function validateChatText(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AppError(400, "Message text must be a string", "INVALID_MESSAGE");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AppError(400, "Message cannot be empty", "EMPTY_MESSAGE");
  }
  if (trimmed.length > MAX_CHAT_LENGTH) {
    throw new AppError(
      400,
      `Message cannot exceed ${MAX_CHAT_LENGTH} characters`,
      "MESSAGE_TOO_LONG"
    );
  }
  if (HTML_OR_SCRIPT_PATTERN.test(trimmed)) {
    throw new AppError(400, "HTML or script content is not allowed in chat", "UNSAFE_CONTENT");
  }
  return trimmed;
}

export async function sendChatMessage(
  pool: Pick<DbPoolLike, "query" | "connect">,
  input: SendChatInput,
  deps: SendChatDependencies
): Promise<ChatMessage> {
  const matchId = input.matchId.trim();
  if (!matchId || matchId.length > 64) {
    throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
  }

  const text = validateChatText(input.text);

  // Enforce sliding-window rate limit BEFORE calling AI moderation.
  // Blocked moderation attempts still count toward the user's rate limit.
  const rateLimit = await deps.rateLimiter.consume(input.userId);
  if (!rateLimit.allowed) {
    throw new AppError(
      429,
      "Rate limit exceeded. Maximum 5 messages per 10 seconds.",
      "RATE_LIMITED",
      rateLimit.retryAfterSeconds
    );
  }

  const matchRes = await pool.query<{ id: string }>(
    "SELECT id FROM matches WHERE id = $1 LIMIT 1;",
    [matchId]
  );
  if (matchRes.rows.length === 0) {
    throw new AppError(404, "Match not found", "MATCH_NOT_FOUND");
  }

  // Fail closed: moderation errors/timeouts throw 503 and nothing is stored or broadcast.
  const moderation = await deps.moderationService.moderateMessage(text);
  if (!moderation.allowed) {
    throw new AppError(
      422,
      "Message was blocked by chat moderation",
      "MESSAGE_BLOCKED"
    );
  }

  const saved = await withTransaction(pool, async (client) => {
    const insertRes = await client.query<{
      id: string | number;
      match_id: string;
      user_id: string;
      text: string;
      created_at: string | Date;
    }>(
      `
      INSERT INTO chat_messages (match_id, user_id, text, moderation_category)
      VALUES ($1, $2, $3, $4)
      RETURNING id, match_id, user_id, text, created_at;
      `,
      [matchId, input.userId, text, moderation.category]
    );

    const row = insertRes.rows[0];
    if (!row) {
      throw new AppError(500, "Failed to save chat message", "CHAT_SAVE_FAILED");
    }

    const createdAt =
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);

    return {
      id: String(row.id),
      match_id: row.match_id,
      user_id: row.user_id,
      name: input.userName,
      text: row.text,
      created_at: createdAt
    };
  });

  // Broadcast ONLY after PostgreSQL transaction commits.
  if (deps.onChatCommitted) {
    try {
      deps.onChatCommitted(saved);
    } catch (listenerError) {
      const message =
        listenerError instanceof Error ? listenerError.message : "Unknown chat listener error";
      console.error("[chatService] Post-commit listener failed:", message);
    }
  }

  return saved;
}

export async function getChatHistory(
  pool: Pick<DbPoolLike, "query">,
  matchId: string,
  limit: number = DEFAULT_CHAT_HISTORY_LIMIT
): Promise<ChatMessage[]> {
  const normalizedMatchId = matchId.trim();
  if (!normalizedMatchId || normalizedMatchId.length > 64) {
    throw new AppError(400, "Invalid match ID", "INVALID_MATCH_ID");
  }

  const safeLimit = Math.min(MAX_CHAT_HISTORY_LIMIT, Math.max(1, limit));

  const result = await pool.query<{
    id: string | number;
    match_id: string;
    user_id: string;
    name: string;
    text: string;
    created_at: string | Date;
  }>(
    `
    SELECT c.id, c.match_id, c.user_id, u.name, c.text, c.created_at
    FROM chat_messages c
    JOIN users u ON u.id = c.user_id
    WHERE c.match_id = $1
    ORDER BY c.created_at ASC, c.id ASC
    LIMIT $2;
    `,
    [normalizedMatchId, safeLimit]
  );

  return result.rows.map((row) => ({
    id: String(row.id),
    match_id: row.match_id,
    user_id: row.user_id,
    name: row.name,
    text: row.text,
    created_at:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at)
  }));
}
