# Krikbuzz Live

A mobile-first real-time cricket match centre built with **React + TypeScript + Vite**, **Node.js + Express + TypeScript**, **PostgreSQL (`pg`)**, **native WebSocket (`ws`)**, and **grounded AI services**.

## Current Status (Phases 1–8 Complete)
- **Phase 1:** Express + TypeScript backend, `pg` pool (`max: 5`), migrations, `"demo"` seed, `GET /api/health`, `GET /api/matches`
- **Phase 2:** `bcrypt` + HS256 JWT auth, `fan`/`admin` RBAC, env-driven admin bootstrap
- **Phase 3:** Transactional ball simulator (every 3s), monotonic `seq`, 1-based overs, innings transitions
- **Phase 4:** Native `ws` hub at `/ws?matchId=<id>&since=<seq>` with buffered reconnect replay and deduplication
- **Phase 5:** Over predictions with `FOR UPDATE` locking, 10/3/0 scoring, partial-over policy, persistent leaderboard
- **Phase 6:** Persistent fan chat, sliding-window rate limit (5 / 10s -> `429`), fail-closed AI moderation (`422` / `503`)
- **Phase 7:** Persistent `ball_commentaries` outbox + async worker (with deterministic fallback), SQL-grounded `POST /api/matches/:id/ask`
- **Phase 8:** Mobile-first React + TypeScript + Vite match centre (`client/`) with live scoreboard, ball-by-ball feed, AI commentary, predictions, leaderboard, fan chat, Ask the Match, auth screens, and optional admin simulate control

## Local Development

### Backend (`backend/`)
```bash
cd backend
cp .env.example .env
npm install
npm run migrate
npm run seed
npm run dev
```

### Frontend (`client/`)
```bash
cd client
cp .env.example .env
npm install
npm run dev
```
The Vite dev server proxies `/api` and `/ws` to `http://localhost:4000` / `ws://localhost:4000`.

## Environment Variables
- **Backend (`backend/.env.example`):** `DATABASE_URL`, `JWT_SECRET`, `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `AI_TIMEOUT_MS`, `SIMULATOR_ENABLED`, `SIMULATOR_INTERVAL_MS`, `COMMENTARY_WORKER_ENABLED`, `COMMENTARY_POLL_INTERVAL_MS`, `COMMENTARY_CONCURRENCY`, `COMMENTARY_MAX_ATTEMPTS`.
- **Frontend (`client/.env.example`):** `VITE_API_BASE_URL`, `VITE_WS_BASE_URL` (leave empty for same-origin deployment; never place secrets in `VITE_*` variables).

## Build & Verification
```bash
# Backend
cd backend && npm run typecheck && npm run build && npm test

# Frontend
cd client && npm run typecheck && npm test && npm run build
```
