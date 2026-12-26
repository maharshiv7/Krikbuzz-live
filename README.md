# Krikbuzz Live

Real-time mobile-first cricket match centre with live WebSocket ball-by-ball updates, over-run predictions & leaderboard, rate-limited & AI-moderated fan chat, grounded AI commentary, and "Ask the match" stats Q&A.

## Live Links

- **Frontend (Vercel):** https://krikbuzz-live-ten-green.vercel.app
- **Backend API (Render):** https://krikbuzz-live-aino.onrender.com
- **WebSocket Feed:** `wss://krikbuzz-live-aino.onrender.com/ws?matchId=demo&since=0`

## Architecture

```text
+-------------------------------------------------------------------+
|  Web Client (React 19 + Vite + Tailwind) - Vercel                 |
|  Match Centre Home | Live Scoreboard & Feed | Scorecard | XI      |
|  Over Predictions | Leaderboard | Fan Chat | Ask the Match        |
+-------------------------------+-----------------------------------+
                                | HTTPS (Bearer JWT) + WSS (/ws)
                                v
+-------------------------------------------------------------------+
|  API & WebSocket Hub (Node.js + Express 5 + ws) - Render          |
|                                                                   |
|  - Auth & RBAC (JWT, bcryptjs, fan vs admin)                      |
|  - Ball Simulator ("demo", ~3s loop, MongoDB lease lock)          |
|  - In-Memory Recent Ball Cache + WS Replay-Then-Live Hub          |
|  - Prediction Scorer (over completion / innings end / recovery)   |
|  - Chat Moderation & Rate Limiter (5 msgs / 10s atomic update)    |
|  - AI Commentary, Ask & Innings Summaries (Groq / Gemini fallback)  |
|  - Offline PWA Scorecard (Manifest, Icons & Cache-Busting SW)      |
|  - Web Push Wicket Alerts (web-push + VAPID, 60s TTL)             |
|  - Optional Redis Pub/Sub Hub (multi-instance fan-out + healing)  |
+----------------+----------------+---------------+-----------------+
                 |                |               |
                 v                v               v
+----------------------+  +---------------+  +----------------------+
|  MongoDB Atlas       |  | Redis Pub/Sub |  | LLM Providers        |
|  - users, balls      |  | (Optional     |  | - Groq / Gemini REST |
|  - matches, locks    |  |  REDIS_URL)   |  | - QuotaManager cap   |
|  - predictions, chat |  |  Multi-node   |  | - Template/rule      |
|  - summaries, limits |  |  fan-out      |  |   fallbacks          |
+----------------------+  +---------------+  +----------------------+
```

## Setup

### Prerequisites
- Node.js 20+
- A MongoDB Atlas cluster URI (`mongodb+srv://...`)

### 1. Backend (`server/`)
```bash
cd server
npm install
cp .env.example .env
# Generate VAPID keys for Web Push wicket alerts (optional, recommended):
npx web-push generate-vapid-keys
# Fill in your values in server/.env (optionally set REDIS_URL=redis://127.0.0.1:6379)
npm run dev
```

### 2. Frontend (`client/`)
```bash
cd client
npm install
cp .env.example .env
# Set VITE_API_URL in client/.env (http://localhost:4000 locally)
npm run dev
```

## Environment Variables (Names Only)

### Server (`server/.env`)

Required:
- `MONGODB_URI`
- `JWT_SECRET`
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD`

Optional / Integrations:
- `PORT`
- `CORS_ORIGINS`
- `LLM_API_KEY`
- `LLM_PROVIDER`
- `LLM_MODEL`
- `GROQ_API_KEY`
- `GROQ_MODEL`
- `GEMINI_API_KEY`
- `GEMINI_MODEL`
- `LLM_TIMEOUT_MS`
- `LLM_DAILY_LIMIT`
- `LLM_RESERVED_MODERATION`
- `LLM_RESERVED_ASK`
- `TEST_MONGODB_URI`
- `TEST_DB_NAME`
- `REDIS_URL` (optional; enables multi-instance Redis pub/sub scaling)
- `VAPID_PUBLIC_KEY` (optional; enables Web Push wicket alerts)
- `VAPID_PRIVATE_KEY` (server-only; never exposed to clients)
- `VAPID_SUBJECT` (defaults to `mailto:admin@krikbuzz.live`)

### Client (`client/.env`)
- `VITE_API_URL`

## Test Logins

- **Fan Account (Self-Serve):** Any fan can register instantly via **Sign up** in the UI (or `POST /api/auth/signup`) using any name, email, and password (8–72 UTF-8 bytes) — no invite required. Predictions and Fan Chat unlock immediately after signing in.
- **Admin Account (`Bowl a ball` / `/simulate`):** Seeded idempotently on server startup from `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `server/.env` / Render Environment Variables. *(Real admin credentials are never committed to Git or `README.md`.)*

## Feature Status

| Area | Status | Notes |
| :--- | :--- | :--- |
| Auth, JWT & RBAC (`fan` vs `admin`) | Implemented | Normalized email, bcryptjs, 72-byte check, 401/403 enforcement |
| Live T20 Simulator & Distributed Lease | Implemented | Single-writer `SimulatorLock`, `2.5s` loop, monotonic `seq`, match `"demo"` |
| WebSocket Replay-Then-Live & Recent Cache | Implemented | 200-ball cache + MongoDB fallback, buffer-before-query, slow-client drop |
| Over Predictions & Live Leaderboard | Implemented | Atomic lock queue, unique index, +10/+3 scoring, voiding, restart recovery |
| Real-Time Fan Chat & Moderation | Implemented | Atomic 5 msg / 10s rate limit, EN/HI/GU word list + 1.5s LLM check, optimistic UI |
| AI Commentary, Ask the Match & Daily Quota | Implemented | Non-blocking, validator + template fallback, 11 grounded intents, quota reserve |
| Match Centre, Scorecard, XI & Win % | Implemented | Both-innings scorecard, Manhattan chart, P'ship, Playing XI, deterministic win % |
| Responsive UI & Accessibility (M7) | Implemented | Mobile-first `360px`–`1280px`, keyboard roving tabs, dialog focus management |
| Multi-Instance Redis Pub/Sub Scaling (`G1`) | Implemented | Optional `REDIS_URL`, seq-gap DB healing, automatic DB polling fallback |
| AI 3-Highlight Innings Summary (`G2`) | Implemented | Triggered on `inningsEnded`, exact fact validation, unique index + recovery |
| Offline PWA Scorecard | Implemented | Manifest, icons, cache-busting SW, offline indicator, reconnect sync |
| Web Push Wicket Alerts | Implemented | `web-push` + VAPID, 60s TTL, endpoint allowlist, iOS Home Screen prompt, logout cleanup |
| Voice Ask (Optional) | Not implemented | Out of scope for current release |

## Reconnect Replay (No Gaps, No Duplicates)

1. Every delivery gets a monotonically increasing integer `seq` on match `"demo"` (unique index on `(matchId, seq)` in MongoDB; `matchNumber` increments forever across match loops, and `innings` is strictly `1` or `2`).
2. When a client connects or reconnects to `/ws?matchId=<id>&since=<seq>`:
   - The hub **immediately attaches the live listener and buffers incoming live deliveries BEFORE reading history** so a ball saved mid-query is never missed.
   - History (`seq > since`) is served from an ordered in-memory recent ball cache, falling back to MongoDB when `since` predates the cache.
   - Buffered live balls are flushed afterward, skipping any `seq <= lastSentSeq`.
   - If `since` exceeds the server's latest `seq`, the server clamps to latest `seq` so new live balls continue arriving.
3. On the client, live scorecards and feeds deduplicate by `seq` and store `(matchNumber, innings)` so transitions between innings or new matches reset cleanly.

## How AI Invents No Stats

- **AI Ball Commentary (`CommentaryService`):**
  - Runs asynchronously after a ball is persisted and broadcast over WebSocket, so the live feed never blocks (`type: "commentary"` carries `ballSeq`, not `seq`).
  - Only invoked when watchers are connected on the lease-holding instance, with intermediate backlog dropped.
  - LLM output must pass `validateCommentaryLine()`: rejects scorelines (`120/3`), ungrounded numbers or run words, invented concepts (`partnership`, `target`, `strike rate`, `economy`, `mph`), non-participating squad players, and mismatched extras or dismissal types.
  - Invalid outputs or quota exhaustion cleanly fall back to deterministic `buildTemplateCommentary(ball)` tagged `commentarySource: "template"`.
- **Ask the Match (`AskService`):**
  - Untrusted fan text is checked first by `isRefusableQuestion()` (blocking prompt injections, future predictions, and unrelated/untracked topics like weather, toss, or external players).
  - The LLM only returns a fixed JSON intent from 11 allowed queries (`score`, `top_scorer`, `best_bowler`, `top_performers`, `player_stats`, `fours`, `sixes`, `target`, `required_rate`, `last_over`, `win_probability`) or `refuse`. It **never generates numbers or prose answers**.
  - Code loads the stored deliveries for the target match/innings from MongoDB, computes every figure deterministically, handles ties and empty states, and formats the response. Deterministic intent matching also handles common questions if the LLM fails, times out, or conservatively refuses.
- **AI Innings Summary (`InningsSummaryService`):**
  - Triggers asynchronously on the bowling instance after an innings ends (`all_out`, `overs_completed`, or `target_reached`) and enforces one summary per `(matchId, matchNumber, innings)` via a unique index, recovering missing summaries on restart.
  - Code computes the final score and selects the 3 highlights (top batter, best bowler, biggest over) directly from stored balls; the LLM only phrases those 3 highlights.
  - `validateInningsSummary()` rejects outputs with wrong numbers, wrong player names, or `!== 3` highlights, falling back to `buildTemplateInningsSummary()` (`source: "template"`), while `QuotaManager` continues reserving daily quota for moderation and Ask. Broadcasts over WebSocket as `type: "summary"` (no `seq`) and serves stored summaries on reconnect/refresh (`GET /api/matches/:id/summaries`).

## What Breaks First at 100,000 Fans

1. **Single-Process WebSocket Hub & Render Instance Limits:** A single Node process on a free/small instance (0.1 CPU / 512 MB RAM) will hit OS file-descriptor limits, TLS handshake CPU saturation, and event-loop delays fanning out messages across 100,000 sockets.
2. **In-Memory Hub Isolation:** Scaling horizontally behind a load balancer requires moving fan-out (`ball`, `commentary`, `chat`, `leaderboard`) from per-instance memory/MongoDB polling to Redis Pub/Sub so every WS node receives events immediately.
3. **MongoDB Write & Connection Contention:** Bursty `POST /api/matches/:id/chat`, `POST /api/matches/:id/ask` rate-limit updates, and prediction scoring writes would contend on Atlas connection pools and hot rate-limit documents; rate-limiting should move to Redis counters (`INCR`/`EXPIRE` or Lua sliding window), with cold replay served from a shared cache/CDN.

## Test Commands

Server unit, integration & contract tests (run sequentially against `krikbuzz_live_test`, mocked LLMs):
```bash
cd server
npm test
```

WebSocket 50-client fan-out & reconnect load test (single instance or split across 2 Redis-backed instances):
```bash
cd server
node scripts/load-test.js http://localhost:4000
# Split 50 clients across 2 local instances sharing Redis (add --failover to test stopping an instance):
node scripts/load-test.js http://localhost:4001 http://localhost:4002 --duration 20
# Against Render (e.g. 3-minute run):
node scripts/load-test.js https://krikbuzz-live-aino.onrender.com --duration 180
```

Client unit/UI tests and production build:
```bash
cd client
npm test
npm run build
```

## Honest Limitations

- **Free AI Quota & Template Commentary:** `QuotaManager` enforces a daily cap (`LLM_DAILY_LIMIT`) and reserves budget for chat moderation and Ask so live commentary cannot exhaust it. When free-tier Groq/Gemini rate limits are hit or daily commentary quota runs out, balls automatically use deterministic template commentary (`commentarySource: "template"`).
- **LLM Moderation Timeout Budget:** Chat moderation enforces a ~1.5 s combined timeout across primary and fallback LLMs. If both time out or fail, word-list-clean messages are allowed (`source: "llm_fallback"`) and logged so chat remains responsive.
- **Cold Starts on Free Hosting:** Render free instances spin down when idle, causing an initial 20–45 second wake-up delay on the first API request (explained in the UI loading banner).
- **Single-Match Simulation & Optional Scope:** Only match `"demo"` is active (`GET /api/matches` returns only `"demo"` and unknown match IDs return `404`). **G1** (2-instance Redis pub/sub scaling when `REDIS_URL` is configured), **G2** (AI 3-highlight innings summaries), **Offline PWA Scorecard**, and **Web Push Wicket Alerts** (sent by the active bowling instance with 60s TTL, stored data only, no old alerts on restart, expired subscription cleanup, logout device cleanup, and iOS Home Screen guidance) are implemented; voice Ask is not implemented.

## AI Usage Log

### Development Assistance
- **AI Coding Assistant:** Used Antigravity / Gemini for scaffolding Express routes, Mongoose schemas, React/Tailwind components, load-test diagnostics, documentation (`README.md`, `ARCHITECTURE.md`), and Vitest test suites.
- **Human Review & Verification:** Every requirement, security rule (JWT, RBAC, Push endpoint allowlists, secret scanning), database index, and UI flow was reviewed against tests (Vitest + Supertest + React Testing Library) and live Render/Vercel checks.

### Runtime AI Models & Safeguards
- **Primary / Fallback LLMs:** Groq (`GROQ_MODEL`, fast low-latency default) with automatic fallback to Gemini (`GEMINI_MODEL`) via native REST `fetch` in `server/src/ai/llmClient.js`.
- **Where Runtime AI Is Used:**
  1. **Chat Moderation (`moderation.js`):** Checks word-list-clean messages within a ~1.5s budget to distinguish harmless cricket banter (*"he killed that bowler"*) from real abuse across English, Hindi, and Gujarati.
  2. **Ball Commentary (`commentaryService.js`):** Phrases 1-line ball commentary asynchronously after ball broadcast, only while watchers exist, verified by `validateCommentaryLine()` against fabricated stats.
  3. **Ask the Match (`askService.js`):** Classifies natural fan questions into 1 of 11 fixed queries (or `refuse`); server code computes all numbers from stored balls.
  4. **Innings Summaries (`inningsSummaryService.js`):** Phrases 3 server-selected innings highlights, validated strictly for exact runs, wickets, overs, and player names before persistence.
