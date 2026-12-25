# Phase 7 Implementation Plan — AI Commentary + Ask the Match

## Existing Code Reused
- `backend/src/config/env.ts` (`aiApiKey`, `aiBaseUrl`, `aiModel`, `aiTimeoutMs`)
- `backend/src/db/pool.ts` (`withTransaction`)
- `backend/src/services/matchService.ts` (`commitNextBall` transaction + post-commit listener pattern)
- `backend/src/services/scoring.ts` (`formatOvers`, `calculateRunRate`)
- `backend/src/services/rateLimiter.ts` (`SlidingWindowRateLimiter` reused for `/ask` throttling)
- `backend/src/realtime/wsHub.ts` (`broadcastEvent`)
- Existing `balls` schema (`match_id`, `seq`, `innings`, `over_number`, `ball_number`, `batter`, `bowler`, `bat_runs`, `extras`, `extra_type`, `total_runs`, `is_wicket`, `wicket_type`, `legal`)

## Files to Create
- `backend/src/db/migrations/006_ai_commentary.sql` — `ball_commentaries` outbox table + FK to `balls(match_id, seq)` + pending/lease indexes
- `backend/src/services/aiProvider.ts` — reusable OpenAI-compatible JSON completion adapter with `AbortController`, timeout, and secret-safe error handling
- `backend/src/services/commentaryService.ts` — AI commentary generation, strict validation (≤180 chars, single-line), deterministic fallback, outbox enqueue, startup reconciliation, and `GET /api/matches/:id/commentary?since=<seq>`
- `backend/src/services/commentaryWorker.ts` — non-blocking background worker using `FOR UPDATE SKIP LOCKED` lease claiming, bounded concurrency, exponential backoff retry, lease recovery, and graceful shutdown
- `backend/src/services/askIntentService.ts` — allowlisted intent classifier (`current_score`, `top_scorer`, `wickets`, `run_rate`, `overs_completed`, `unsupported`) with prompt-injection resistance and deterministic fallback
- `backend/src/services/askMatchService.ts` — parameterized SQL-grounded answer builder inserting verified numerical stats from PostgreSQL
- `backend/tests/ai.test.ts` — unit & WebSocket tests for commentary, non-blocking delivery, Ask the Match, and anti-hallucination
- `backend/tests/ai.pg.integration.test.ts` — real PostgreSQL integration test gated by `TEST_DATABASE_URL`
- `README.md` & `ARCHITECTURE.md` — documenting commentary outbox, worker lifecycle, Ask the Match SQL grounding, and fallback behavior

## Files to Modify
- `backend/src/services/matchService.ts` — enqueue `ball_commentaries` pending row inside `commitNextBall()` transaction (zero AI calls in transaction!)
- `backend/src/realtime/wsHub.ts` — add `broadcastCommentary()` event
- `backend/src/routes/matches.ts` — add `GET /api/matches/:id/commentary?since=<seq>` and `POST /api/matches/:id/ask`
- `backend/src/app.ts`, `backend/src/config/env.ts`, `backend/.env.example`, `backend/src/server.ts` — wire commentary worker, env vars, and `/ask` limiter
- `backend/tests/db-init.test.ts` — include migration `006_ai_commentary.sql`

## Commentary Job Architecture
1. `commitNextBall()` inserts into `balls` **and** inserts a `pending` row into `ball_commentaries` in the **same** PostgreSQL transaction.
2. Ball commits and broadcasts to WebSocket clients immediately (never waits for AI).
3. `CommentaryWorker` polls and claims pending/expired-lease rows with `FOR UPDATE SKIP LOCKED`, commits the `processing` lease, **releases the DB connection**, calls the AI provider, then updates `completed` (`ai` or `fallback` after bounded exponential retries) and broadcasts `{ type: "commentary", matchId, seq, commentary, source }`.

## Ask the Match Intent Architecture
1. Validate question (non-empty, ≤300 chars) and apply per-IP/user rate limit.
2. Classify question via LLM into strict allowlisted intent (or deterministic fallback if AI unavailable/malformed).
3. Execute parameterized SQL against `matches`/`balls` for the active innings.
4. Backend formats `{ answer }` inserting verified DB figures directly — the LLM never outputs match statistics.
