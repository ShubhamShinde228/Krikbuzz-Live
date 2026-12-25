# Krikbuzz Live

> Krikbuzz Live is a mobile-first cricket match centre with a continuously simulated demo match, live scoreboard and sequenced ball-by-ball WebSocket feed. It includes JWT authentication, persistent PostgreSQL storage, over predictions, a live leaderboard and moderated fan chat. AI generates asynchronous ball commentary and answers supported match questions using SQL-derived facts, with safe refusals for unsupported questions.

## Status (Phases 1–9 Complete; Cloud Deployment Pending User Credentials)
- **Public URL:** _Not yet deployed (requires Aiven PostgreSQL + Oracle Cloud / Render account credentials)_
- **GitHub Repository:** https://github.com/ShubhamShinde228/Krikbuzz-Live

## Technology Stack
- **Frontend (`client/`):** React 19, TypeScript, Vite 6, custom dark broadcast CSS design system, Vitest + Testing Library
- **Backend (`backend/`):** Node.js, Express 4, TypeScript 5, native WebSocket (`ws`), `pg`, `bcrypt`, `jsonwebtoken`, `helmet`, `cors`
- **Database:** PostgreSQL 13+ (Aiven TLS free tier, `PG_POOL_MAX=5` within 20-connection limit)
- **AI:** OpenAI-compatible backend provider (`AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `AI_TIMEOUT_MS`)

## Local Development
```bash
# Backend
cd backend && cp .env.example .env && npm install
npm run migrate && npm run seed && npm run dev

# Frontend (separate terminal)
cd client && cp .env.example .env && npm install
npm run dev
```

## Explicit Production Commands
```bash
# 1. Run migrations explicitly (never destructive auto-init in prod)
cd backend && npm run migrate

# 2. Seed persistent demo match ('demo') idempotently
cd backend && npm run seed

# 3. Build backend & frontend (single-origin Docker build recommended)
docker compose up -d --build

# 4. Verify health
curl https://your-subdomain.duckdns.org/api/health
# Expected exact response: {"status":"ok"}
```

## Deployment Guide

### Option A (Primary, Always-On): Oracle Cloud Always Free Ampere A1
1. Provision an Ubuntu ARM64 Ampere A1 VM (if capacity is available in your home region).
2. Open inbound TCP ports `80` and `443` in both Oracle VCN security list and VM firewall.
3. Install Docker Engine + Docker Compose plugin and Caddy.
4. Point a DuckDNS hostname (keep token private) to the VM public IP and update `Caddyfile`.
5. Copy `backend/.env.production.example` to `backend/.env` (`cp backend/.env.production.example backend/.env`) and fill in your Aiven `DATABASE_URL` (`PG_SSL=true`, `PG_POOL_MAX=5`), strong `JWT_SECRET` (`openssl rand -hex 32`), and `AI_API_KEY`.
6. Run `npm run migrate && npm run seed` once against Aiven.
7. Start exactly **one** replica via `docker compose up -d --build` (prevents duplicate simulator/commentary workers).
8. Start Caddy (`sudo systemctl reload caddy`) to provision HTTPS and proxy `/ws` upgrades.

### Option B (Fallback): Render
- Deploy using the root `Dockerfile` as a single Web Service with environment variables from `backend/.env.production.example`.
- **Important caveat:** Render **free** web services spin down after 15 minutes of inactivity and take ~1 minute to wake, which interrupts an always-live simulator. Use a paid Starter instance ($7/mo) if continuous background simulation is required.

## Verified Test Results (Executed Locally)
- **Backend (`backend/`):** `typecheck` passed, `build` passed, `npm test` executed in final regression (3 PostgreSQL integration tests skipped because `TEST_DATABASE_URL` is unset).
- **Frontend (`client/`):** `typecheck` passed, `10/10` tests passed, `vite build` passed (`250.84 kB` JS / `77.19 kB` gzip).
- **50-client native `ws` load test (local in-process):** `50/50` connected, `250/250` deliveries observed, `0` missing, `0` duplicate, `0` out-of-order, reconnect replay verified, **p50 = `3.09 ms`**, **p95 = `6.50 ms`**, **max = `6.91 ms`** (< 1000 ms target).
- **Run load test:** `cd backend && npx tsx tests/load/ws-load-test.ts`

## Known Limitations
- Live Aiven PostgreSQL integration tests, live LLM provider calls, and public HTTPS/WSS browser verification must be run after provisioning external credentials.
- Single-instance in-memory rate limiter and WebSocket room registry (see `ARCHITECTURE.md` for horizontal scaling path).

## GitHub Repository Metadata
- **Suggested Description:** Real-time cricket match centre with Express, PostgreSQL, native WebSockets with reconnect replay, over predictions, moderated fan chat, async AI commentary, and SQL-grounded Ask the Match.
- **Suggested Topics:** `typescript`, `react`, `vite`, `express`, `postgresql`, `websocket`, `realtime`, `cricket`, `ai`, `docker`, `full-stack`
