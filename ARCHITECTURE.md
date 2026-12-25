# Krikbuzz Live — Architecture

## System Overview
- **Backend (`backend/`):** Express + TypeScript API (`/api/*`), native `ws` server (`/ws`), transactional ball simulator, and database-backed async AI commentary worker.
- **Frontend (`client/`):** React + TypeScript + Vite mobile-first match centre communicating over REST and native WebSocket.

## Core Backend Guarantees
1. **Store before broadcast:** Every ball commits to PostgreSQL with `SELECT ... FROM matches WHERE id = $1 FOR UPDATE` allocating a monotonically increasing `last_seq` before any WebSocket broadcast.
2. **Gap-free WebSocket replay:** Sockets connecting to `/ws?matchId=<id>&since=<seq>` register in `replaying` mode before querying PostgreSQL. Live events arriving during replay are buffered, then flushed in ascending order and deduplicated by `seq`.
3. **Race-free prediction locking:** `POST /api/matches/:id/predictions` acquires the same `matches` row lock (`FOR UPDATE`) and checks whether any delivery (legal or illegal) exists for the target over.
4. **Fail-closed chat moderation:** `POST /api/matches/:id/chat` runs a sliding-window rate limiter (5 msgs / 10s -> `429`) before AI moderation. Provider timeouts or malformed responses fail closed with HTTP `503`.
5. **Commentary outbox:** `commitNextBall()` inserts a `pending` row into `ball_commentaries` in the same transaction as the ball. `CommentaryWorker` claims rows with `FOR UPDATE SKIP LOCKED`, releases the DB connection before calling AI, retries with exponential backoff, and falls back deterministically.
6. **SQL-grounded Ask the Match:** `askIntentService.ts` classifies into a strict allowlist; `askMatchService.ts` computes all stats with parameterized SQL and formats `{ answer }` directly from verified rows.

## Frontend Architecture (`client/src/`)
- **`types/`** — Shared TypeScript interfaces matching exact backend response contracts.
- **`services/`** — Typed `fetch` wrappers (`api.ts`, `authService.ts`, `matchService.ts`, `predictionService.ts`, `chatService.ts`, `aiService.ts`) using `VITE_API_BASE_URL` / `VITE_WS_BASE_URL` with automatic HTTPS->WSS / HTTP->WS derivation.
- **`hooks/`** — `useAuth` (`sessionStorage` Bearer token, never passwords), `useMatch`, `useBallFeed` (deduped by `seq` with `lastSeqRef`), `useCommentary` (keyed by exact `seq`), and `useWebSocket` (exponential backoff reconnect preserving `lastSeqRef`).
- **`components/` & `pages/`** — `MatchPage`, `LoginPage`, `SignupPage`, plus reusable domain cards (`Scoreboard`, `BallFeed`, `PredictionCard`, `LeaderboardCard`, `ChatPanel`, `AskMatchPanel`, `MatchHeader`).
- **Responsive layout:** Desktop 2-column broadcast layout; mobile compact header + sticky `Score | Predict | Chat | AI` tab bar.

## WebSocket Client Flow
1. Fetch match metadata (`GET /api/matches`).
2. Fetch bounded recent history (`GET /api/matches/:id/balls?since=<last_seq - 30>`), leaderboard, chat history, and commentary.
3. Initialize `lastSeqRef` from the latest received ball sequence.
4. Open native WebSocket `/ws?matchId=demo&since=<lastSeqRef>`.
5. On disconnect, show `Reconnecting...` status, retry with exponential backoff (`1s..15s`) sending the preserved `lastSeqRef`, and refresh commentary/chat/leaderboard after reconnect.
