# Krikbuzz Live — Architecture

## System Overview
Single Express + TypeScript backend hosting REST APIs (`/api/*`), native WebSocket server (`/ws`), transactional ball simulator, and database-backed async AI commentary worker.

## Core Design Guarantees
1. **Store before broadcast:** Every ball commits to PostgreSQL with `SELECT ... FROM matches WHERE id = $1 FOR UPDATE` allocating a monotonically increasing `last_seq` before any WebSocket broadcast.
2. **Gap-free WebSocket replay:** Sockets connecting to `/ws?matchId=<id>&since=<seq>` register in `replaying` mode before querying PostgreSQL. Live events arriving during replay are buffered, then flushed in ascending order and deduplicated by `seq`.
3. **Race-free prediction locking:** `POST /api/matches/:id/predictions` acquires the same `matches` row lock (`FOR UPDATE`) and checks whether any delivery (legal or illegal) exists for the target over.
4. **Fail-closed chat moderation:** `POST /api/matches/:id/chat` runs a sliding-window rate limiter (5 msgs / 10s -> `429`) before AI moderation. Provider timeouts or malformed responses fail closed with HTTP `503`.

## Commentary Outbox & Worker Lifecycle (Phase 7)
1. `commitNextBall()` inserts into `balls` and enqueues a `pending` row into `ball_commentaries` in the same PostgreSQL transaction.
2. The ball broadcasts immediately without waiting for AI.
3. `CommentaryWorker` claims `pending` or expired-lease `processing` rows using `FOR UPDATE SKIP LOCKED`, commits the lease, and releases the DB connection before calling the AI provider.
4. On success, commentary is validated (single-line, <=180 chars), saved with `source = 'ai'`, mirrored to `balls.commentary`, and broadcast as `{ type: "commentary", matchId, seq, commentary, source }`.
5. On failure, jobs retry with exponential backoff up to `COMMENTARY_MAX_ATTEMPTS`, then persist deterministic fallback commentary (`source = 'fallback'`).

## Ask the Match — Anti-Hallucination Design (Phase 7)
- `askIntentService.ts` classifies questions into a strict allowlist (`current_score`, `top_scorer`, `wickets`, `run_rate`, `overs_completed`, `unsupported`), with a conservative deterministic fallback if AI fails or returns invalid output.
- `askMatchService.ts` executes parameterized SQL queries for the active innings:
  - Team score sums `total_runs` (including extras).
  - Top scorer sums `bat_runs` (excluding extras).
  - Overs and run rate count `legal = TRUE` deliveries only.
- The backend formats the final `{ answer }` string directly from verified SQL rows — the LLM never produces numbers or SQL.
