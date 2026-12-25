# Krikbuzz Live — Architecture

## Production Architecture
```text
Browser (React SPA)
   |
   | HTTPS + WSS (single origin via Caddy)
   v
Express + Native ws Server (1 replica)
   |-- /api/*        REST API (Auth, Matches, Predictions, Leaderboard, Chat, Ask)
   |-- /ws           Native WebSocket hub (buffered replay + dedupe by seq)
   |-- BallSimulator Single-instance 3s timer (inFlight lock)
   |-- CommentaryWorker Outbox poller (FOR UPDATE SKIP LOCKED)
   |-- Client static SPA bundle (client/dist)
   |
   +--> PostgreSQL (Aiven TLS, PG_POOL_MAX=5)
   +--> OpenAI-compatible AI Provider (backend-only)
```

## Database Schema (Migrations `001`–`006`)
1. `users` (`id`, `name`, `email` unique case-insensitive, `password_hash`, `role IN ('fan','admin')`)
2. `matches` (`id`, `title`, `team_a`, `team_b`, `overs_limit`, `status`, `current_innings`, `runs`, `wickets`, `balls_bowled`, `last_seq`, `target`)
3. `balls` (`id`, `match_id`, `seq`, `innings`, `over_number`, `ball_number`, `batter`, `bowler`, `bat_runs`, `extras`, `extra_type`, `total_runs`, `is_wicket`, `wicket_type`, `legal`, `*_after`, `commentary`, `UNIQUE(match_id, seq)`)
4. `predictions` (`id`, `match_id`, `user_id`, `innings`, `over_number`, `bucket`, `actual_runs`, `actual_bucket`, `points`, `scored_at`, `UNIQUE(match_id, user_id, innings, over_number)`)
5. `chat_messages` (`id`, `match_id`, `user_id NOT NULL`, `text`, `moderation_category`, `created_at`)
6. `ball_commentaries` (`id`, `match_id`, `seq`, `commentary`, `status`, `source`, `attempts`, `available_at`, `locked_until`, `last_error_code`, `UNIQUE(match_id, seq)`)

## Key Engineering Guarantees
- **Store before broadcast:** Balls commit with `SELECT ... FROM matches WHERE id = $1 FOR UPDATE` before WebSocket broadcast.
- **Reconnect replay:** Sockets register in `replaying` mode before DB query; live events buffer during replay, flush deduplicated by `seq`, then transition to `live`.
- **Prediction locking:** `submitPrediction()` acquires the same `matches` row lock (`FOR UPDATE`) and checks `EXISTS` on `balls` (so even a wide locks the over immediately).
- **Moderation safety:** Sliding-window rate limit (5 msgs / 10s -> `429`) runs before AI moderation; moderation fails closed (`503`).
- **Outbox commentary:** Pending row inserted in the same DB transaction as the ball; worker releases DB connection before external AI HTTP call; falls back deterministically if AI fails.
- **SQL-grounded Ask the Match:** LLM only classifies allowlisted intent; backend executes parameterized SQL and inserts numbers into `{ answer }`.

## Scaling Trade-offs (Single Instance -> 100k Fans)
| Component | Current Single Instance | Large Scale |
|---|---|---|
| Backend | 1 replica | Multiple stateless instances |
| WebSocket fan-out | In-memory room map | Redis / Valkey pub/sub |
| Replay history | PostgreSQL | PostgreSQL + read replicas / cache |
| Simulator | Single timer | Elected leader / single worker |
| Rate limiter | In-memory `SlidingWindowRateLimiter` | Redis implementation of `RateLimiter` |
| AI commentary | In-process `CommentaryWorker` | Dedicated worker pool |
