# Krikbuzz Live — Server (Milestone 1)

Backend skeleton and authentication service for Krikbuzz Live. Built with Node.js (ES modules), Express 5, Mongoose 9, Zod 4, bcryptjs, and jsonwebtoken.

## Setup

1. Copy `.env.example` to `.env` and fill in your values:
   - `MONGODB_URI` — MongoDB Atlas connection string
   - `JWT_SECRET` — long random secret for signing JWTs
   - `ADMIN_EMAIL` — email for the seeded admin account
   - `ADMIN_PASSWORD` — password (8 chars min, 72 bytes max) for the seeded admin account
   - `PORT` — HTTP port (defaults to `4000`)
2. Ensure dependencies are installed (`npm install` inside `server/`).

On startup, the server validates all required env variables, connects to MongoDB, ensures the unique `email` index, and idempotently seeds the admin user. Startup stops with a clear error if `ADMIN_EMAIL` already belongs to a `fan` account.

## Scripts

```bash
npm run dev     # Start server with auto-reload (node --watch)
npm start       # Start server
npm test        # Run Vitest + Supertest suite against an isolated test DB
```

Tests automatically use a separate database (`krikbuzz_live_test` by default, or `TEST_MONGODB_URI` / `TEST_DB_NAME` if set) and refuse to run against the primary app database.

## Endpoints

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Returns `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | Public | Creates a `fan` account; returns `201 { token, user }` |
| `POST` | `/api/auth/login` | Public | Authenticates user; returns `200 { token, user }` |
| `GET` | `/api/matches` | Public | Lists matches with live scorecards |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | Returns `{ balls: [...] }` with `seq > since` ascending |
| `POST` | `/api/matches/:id/simulate` | Bearer (`admin`) | Bowls one ball immediately via the simulator queue |
| `POST` | `/api/matches/:id/predictions` | Bearer | Predicts next over runs bucket (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/leaderboard` | Public | Returns ranked prediction points per fan for the match |
| `GET` | `/api/matches/:id/chat` | Public | Returns recent fan chat messages |
| `POST` | `/api/matches/:id/chat` | Bearer | Posts moderated fan chat (5 msgs/10s limit, `422` if abusive) |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | Replays stored balls (`seq > since`), then streams live balls, `"leaderboard"`, & `"chat"` |

## Load Test

```bash
node scripts/load-test.js http://localhost:4000
```
