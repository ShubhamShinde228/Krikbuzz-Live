# Krikbuzz Live

A real-time cricket match centre built with **Node.js + Express + TypeScript**, **PostgreSQL (`pg`)**, **native WebSocket (`ws`)**, and **grounded AI services**.

## Current Status (Phases 1–7 Complete)
- **Phase 1:** Express + TypeScript backend, `pg` pool (`max: 5`), migrations, `"demo"` seed, `GET /api/health`, `GET /api/matches`
- **Phase 2:** `bcrypt` + HS256 JWT auth, `fan`/`admin` RBAC, env-driven admin bootstrap
- **Phase 3:** Transactional ball simulator (every 3s), monotonic `seq`, 1-based overs, innings transitions
- **Phase 4:** Native `ws` hub at `/ws?matchId=<id>&since=<seq>` with buffered reconnect replay and deduplication
- **Phase 5:** Over predictions with `FOR UPDATE` locking, 10/3/0 scoring, partial-over policy, persistent leaderboard
- **Phase 6:** Persistent fan chat, sliding-window rate limit (5 / 10s -> `429`), fail-closed AI moderation (`422` / `503`)
- **Phase 7:** Persistent `ball_commentaries` outbox + async worker (with deterministic fallback), SQL-grounded `POST /api/matches/:id/ask`

## Environment Variables (`backend/.env.example`)
- `DATABASE_URL` — PostgreSQL 13+ connection string
- `JWT_SECRET` — Strong random secret (>=32 chars in production)
- `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `AI_TIMEOUT_MS` — OpenAI-compatible AI provider settings (backend only)
- `COMMENTARY_WORKER_ENABLED`, `COMMENTARY_POLL_INTERVAL_MS`, `COMMENTARY_CONCURRENCY`, `COMMENTARY_MAX_ATTEMPTS` — Background commentary worker controls
- `SIMULATOR_ENABLED`, `SIMULATOR_INTERVAL_MS` — Always-live demo match simulator controls

## AI Commentary & Ask the Match
- **Commentary Outbox:** Every ball inserts a `pending` row in `ball_commentaries` inside the same PostgreSQL transaction. The worker claims rows with `FOR UPDATE SKIP LOCKED`, calls the AI provider outside any DB transaction, retries with exponential backoff, and falls back deterministically to fact-only commentary if AI fails or is unconfigured.
- **Ask the Match (`POST /api/matches/:id/ask`):** Supported intents are `current_score`, `top_scorer`, `wickets`, `run_rate`, and `overs_completed`. Unknown/injection prompts return a safe refusal. All numerical values and player names come from parameterized SQL queries.

## Local Setup & Verification
```bash
cd backend
cp .env.example .env
npm install
npm run migrate
npm run seed
npm run dev
```

```bash
cd backend
npm run typecheck
npm run build
npm test
# Optional real PostgreSQL integration tests:
# TEST_DATABASE_URL=postgresql://... npm test
```
