# Phase 9 Implementation Plan — Production Testing, Deployment & Submission

## Existing Functionality (Phases 1–8, Commit `0d8b5ef`)
- Express + TypeScript API (`/api/health`, `/api/auth/*`, `/api/matches/*`)
- PostgreSQL migrations `001`–`006` + idempotent `"demo"` seed + env-driven admin bootstrap
- Transactional ball simulator (every `3s`, `FOR UPDATE` row locking, monotonic `last_seq`)
- Native `ws` hub (`/ws?matchId=<id>&since=<seq>`) with buffered reconnect replay & deduplication
- Over predictions (`FOR UPDATE` locking, 10/3/0 scoring, partial-over policy, leaderboard)
- Persistent fan chat, sliding-window rate limit (5/10s), fail-closed AI moderation
- Persistent `ball_commentaries` outbox worker + SQL-grounded `POST /api/matches/:id/ask`
- React 19 + TypeScript + Vite 6 mobile-first match centre (`client/`)

## Untested in Local Environment
- Real Aiven PostgreSQL integration tests (3 suites gated by `TEST_DATABASE_URL`)
- Live external LLM provider calls (moderation, commentary, intent classification)
- Public HTTPS/WSS deployment & incognito browser verification

## Deployment Risks & Mitigations
- **Duplicate simulator/worker:** Run exactly **1** backend replica.
- **Connection exhaustion on Aiven free tier (20 max):** Keep `PG_POOL_MAX=5` and `PG_SSL=true`.
- **Render free-tier spin-down:** Document clearly; prefer Oracle Cloud Always Free Ampere A1 (always-on) or Render paid Starter ($7/mo).
- **Secrets exposure:** Zero `.env` files in Git or Docker image; `gitleaks`/pattern check verified clean; all `npm audit` findings are strictly in devDependencies (`vitest`/`tinypool`/`jsdom`).

## Verification & Hosting Plan
1. Guard all PostgreSQL integration tests with `TEST_DATABASE_URL !== DATABASE_URL` safety helper.
2. Add full 10-endpoint API contract suite (`backend/tests/contract.test.ts`).
3. Add & execute reproducible 50-client native `ws` load test (`backend/tests/load/ws-load-test.ts`).
4. Add single-origin static serving in `backend/src/app.ts` (optional, behind `SERVE_CLIENT_DIST=true`).
5. Add production `Dockerfile` (non-root user, `npm ci --omit=dev`, healthcheck), `.dockerignore`, `docker-compose.yml`, `Caddyfile`, `backend/.env.production.example`.
6. Update `README.md` and `ARCHITECTURE.md` with deployment guides and accurate 3-line submission description.
