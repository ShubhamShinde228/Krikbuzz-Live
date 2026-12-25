# Krikbuzz Live — Implementation Plan

## 1. Current Architecture (Phase 1 Completed)

- **Repository status:** Not yet initialized as a Git repository (`git init` recommended before Phase 2).
- **Runtime:** Node.js `v24.15.0`, npm `11.12.1`.
- **Backend:** [backend/](file:///d:/My_Workspace/AI_Projects/Accio_Project/backend) — Express 4 + TypeScript 5 + `pg` (pool capped at max 10, default 5) + `helmet` + `cors` + `dotenv`.
- **Database:** PostgreSQL 13+ with transactional migration runner (`src/db/migrate.ts`) and idempotent demo match seeder (`src/db/seed.ts`, ID `"demo"`).
- **Existing endpoints:**
  - `GET /api/health` → exact `{"status":"ok"}`
  - `GET /api/matches` → returns `{ matches: [...] }`
- **Existing tests:** Vitest + Supertest (`16/16` passing with mocked `pg` clients; live PostgreSQL not yet installed in this environment).
- **Auth & WebSockets:** Not implemented yet.
- **Frontend:** Not implemented yet.
- **Secrets check:** No `.env` file exists; `backend/.env.example` contains placeholders only; no hardcoded secrets in `src/` or `tests/`.

## 2. Requirements Map (M1–M7) & Evaluation Priorities

| Priority / Req | Feature | Points | Status |
|---|---|---:|---|
| M1 — Realtime & Reconnect | Native `ws` at `/ws?matchId=<id>&since=<seq>`, buffering during replay, deduped ordered delivery | 20 | Pending (Phase 4) |
| M2 — AI Features | Async ball commentary with deterministic fallback + grounded `POST /api/matches/:id/ask` | 18 | Pending (Phase 7) |
| M3 — Predictions & Leaderboard | `POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`, lock on over start, 10/3/0 scoring | 15 | Pending (Phase 5) |
| M4 — Engineering Quality | Tests, clean architecture, error handling, docs, deployment, commit history | 15 | In progress (Phase 1 done, Phase 9 final QA) |
| M5 — Live Feed & Data Model | Transactional ball simulator (≤3s interval), `seq`, `legal`, overs/run-rate math, `GET /api/matches/:id/balls?since=<seq>`, admin `POST /api/matches/:id/simulate` | 12 | Foundation done (Phase 1); simulator pending (Phase 3) |
| M6 — Auth & Roles | `POST /api/auth/signup`, `POST /api/auth/login`, bcrypt, JWT, default `fan` role, env-based admin bootstrap | 10 | Pending (Phase 2) |
| M7 — Fan Chat | `POST /api/matches/:id/chat`, 5 msg / 10s rate limit (`429`), AI moderation (`422`), persistence & broadcast | 10 | Pending (Phase 6) |

## 3. Schema Alignment Gaps (Phase 1 vs Playbook)

Use forward-only SQL migrations (`002_*.sql`, etc.) rather than editing applied `001_initial_schema.sql`:

| Table | Phase 1 (`001_initial_schema.sql`) | Target Playbook Contract | Planned Migration |
|---|---|---|---|
| `users` | `username`, `role IN ('user','scorer','admin')` | `name`, `role IN ('fan','admin')` | Phase 2 (`002_align_users_auth.sql`) |
| `matches` | Missing `last_seq` | `last_seq INTEGER NOT NULL DEFAULT 0` for transactional sequence allocation | Phase 3 (`003_simulator_schema.sql`) |
| `balls` | `sequence_number`, `runs_scored`, `extra_type` | `seq`, `legal`, `bat_runs`, `extras`, `total_runs`, `batter`, `bowler`, `UNIQUE(match_id, seq)` | Phase 3 (`003_simulator_schema.sql`) |
| `predictions` | `prediction_type`, `predicted_value`, `target_over` | `innings`, `over` (1-based), `bucket IN ('0-5','6-10','11+')`, `points_awarded`, `UNIQUE(match_id, user_id, innings, over)` | Phase 5 (`004_predictions_schema.sql`) |
| `chat_messages` | `sender_name`, `message`, nullable `user_id` | Authenticated `user_id NOT NULL`, `text` | Phase 6 (`005_chat_schema.sql`) |

## 4. Recommended Implementation Sequence

1. **Git initialization:** `git init` and commit Phase 1 baseline (commit history is evaluated).
2. **Phase 2 — Auth & Roles:** bcrypt, JWT, Bearer middleware, `fan`/`admin` RBAC, admin bootstrap via env vars, auth tests.
3. **Phase 3 — Ball Simulator & Live Scoreboard:** transactional `last_seq` allocation, 3s simulator loop without overlaps, `GET /api/matches/:id/balls?since=<seq>`, admin-only `POST /api/matches/:id/simulate`, cricket overs/RR math.
4. **Phase 4 — Native WebSocket & Reconnect Replay:** `ws` attached to HTTP server at `/ws?matchId=<id>&since=<seq>`, replay buffer, deduplication, heartbeat, multi-client integration tests.
5. **Phase 5 — Predictions & Leaderboard:** 1-based over convention, lock on first ball of over, 10/3/0 scoring, concurrent submission handling, leaderboard WS updates.
6. **Phase 6 — Fan Chat & Moderation:** per-user sliding-window rate limit (5 / 10s → `429`), AI moderation service with safe fallback (`422`), persistence + WS broadcast.
7. **Phase 7 — AI Commentary & Ask the Match:** non-blocking async ball commentary with deterministic fallback, grounded SQL-backed `POST /api/matches/:id/ask` with safe refusal for missing/unsupported questions.
8. **Phase 8 — React + TypeScript Frontend:** mobile-first match centre in `frontend/` (or `client/`), built and served by the Express backend for single-origin HTTP + WS.
9. **Phase 9 — QA, Docs & Deployment:** contract tests, 50-client WS load test (p50/p95 latency), `README.md`, `ARCHITECTURE.md`, secret audit, deploy & verify live.

## 5. WebSocket Reconnect Strategy (Phase 4)

On connection to `/ws?matchId=<id>&since=<seq>`:
1. Validate `matchId` and `since` (reject invalid match IDs or malformed non-integer `since`).
2. Register socket in `replaying` state immediately **before** querying PostgreSQL.
3. Buffer any newly committed live events arriving for that socket while querying.
4. Query PostgreSQL for all balls where `match_id = $1 AND seq > $2 ORDER BY seq ASC`.
5. Send stored balls in ascending order, then flush buffered live events (deduplicating by `seq`, ignoring any `seq <= lastSentSeq`).
6. Switch socket to `live` delivery mode and clean up gracefully on disconnect/heartbeat timeout.

## 6. Testing Strategy

- **Unit tests (Vitest):** env/pool config, transaction rollback/commit, cricket math, bucket scoring, rate limiter, moderation/AI fallbacks.
- **API contract tests (Supertest):** all required endpoints including `401`/`403` RBAC, `400`/`422`/`429` validation/moderation/rate-limit errors.
- **Live PostgreSQL integration tests:** run migrations, seed, and concurrent sequence/prediction tests against a real PostgreSQL instance (Aiven or local).
- **WebSocket integration & load tests:** multi-client fan-out, disconnect/replay without gaps/duplicates, and 50-client script measuring p50 and p95 latency.

## 7. Deployment Strategy

- **Database:** Aiven PostgreSQL free tier (keep `PG_POOL_MAX=5` within the 20-connection limit).
- **Hosting:** Single always-on Node.js instance serving both `/api/*`, `/ws`, and the built React static bundle (same origin). Prefer Oracle Cloud Always Free (if eligible/available) or Render paid Starter ($7/mo) over Render free tier, which spins down after 15 minutes idle and interrupts the always-live simulator.
- **Target deadline:** Treat **26 December 2026, 11:59 PM IST** as the conservative submission deadline until confirmed otherwise.

## 8. Next Implementation Steps

1. Initialize Git and commit Phase 1 (`backend/`, `.gitignore`, `implementation_plan.md`).
2. Proceed to **Phase 2: Authentication and Admin Roles** (`POST /api/auth/signup`, `POST /api/auth/login`, bcrypt, JWT, RBAC middleware, admin bootstrap, and tests).
