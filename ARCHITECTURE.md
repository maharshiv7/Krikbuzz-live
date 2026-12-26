# Krikbuzz Live — Architecture

Krikbuzz Live is a real-time, mobile-first cricket match platform built around a single-writer match simulator, gap-free WebSocket replay-then-live streaming, over-by-over fan predictions, rate-limited & AI-moderated chat, and strictly data-grounded AI features.

---

## 1. High-Level Topology

```mermaid
flowchart LR
  Fan["Fan / Admin Browser (React 19 + Vite + PWA SW)"]
  Vercel["Vercel Static + SPA Hosting (client/)"]
  API["Node.js + Express 5 + ws Server (server/)"]
  Sim["MatchSimulator (Demo T20 Loop + Lease Lock)"]
  Cache["In-Memory Recent Ball Cache (last 200)"]
  Atlas[("MongoDB Atlas (Single Source of Truth)")]
  Redis[("Redis Pub/Sub (Optional REDIS_URL)")]
  LLM["LLM Providers (Groq primary, Gemini fallback)"]

  Vercel --> Fan
  Fan -->|"HTTPS REST + Bearer JWT"| API
  Fan <-->|"WSS /ws?matchId=demo&since=seq"| API
  API --> Sim
  Sim --> Cache
  Sim -->|"Persist first"| Atlas
  API <-->|"CRUD / Aggregations / Rate Limits"| Atlas
  API <-->|"Cross-instance fan-out & gap heal"| Redis
  API -.->|"Async commentary, Ask intent, Chat mod, Innings summary"| LLM
```

### Core Architectural Invariants
1. **Persist-Before-Broadcast:** Every delivery is written to MongoDB (`balls`) before emitting a live WebSocket event or refreshing caches.
2. **Single Active Simulator:** A distributed MongoDB lease lock (`SimulatorLock`) ensures only one backend instance bowls deliveries at a time, even during overlapping rolling deploys or crashes.
3. **Replay-Then-Live Ordering:** On `/ws` connect or reconnect, the socket attaches to live broadcasts and buffers them **before** reading historical replay (`seq > since`), guaranteeing zero gaps and zero duplicate `seq` numbers.
4. **Never Block the Ball Feed:** Prediction scoring, AI ball commentary, AI innings summaries, and chat moderation run out-of-band after delivery persistence and broadcast.
5. **AI Never Invents Numbers:** LLMs are restricted to JSON classification (`AskService`), guarded phrasing with deterministic verification (`CommentaryService`, `InningsSummaryService`), and abuse classification (`moderateChatMessage`). All cricket statistics and win probabilities are computed in server code from stored MongoDB documents.

---

## 2. Repository Module Map

### Backend (`server/src/`)
| Layer | File | Responsibility |
| :--- | :--- | :--- |
| Bootstrap | [server.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/server.js) | Connects MongoDB, initializes schema indexes, seeds Admin, connects optional `RedisBus`, boots simulator, recovers unscored overs & missing summaries, attaches HTTP + WS hub, handles graceful shutdown |
| HTTP App | [app.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/app.js) | Express 5 app, localhost + `CORS_ORIGINS` allowlist, 100 KB JSON cap, `trust proxy`, route mounting, centralized error handler |
| Auth & RBAC | [routes/auth.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/routes/auth.js), [middleware/auth.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/middleware/auth.js), [utils/auth.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/utils/auth.js), [config/seedAdmin.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/config/seedAdmin.js) | Signup/login with normalized email, `bcryptjs` hashing, JWT verification (`requireAuth`, `createOptionalAuth`), role checks (`requireRole("admin")`), idempotent admin seeding |
| Match Routes | [routes/matches.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/routes/matches.js), [routes/health.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/routes/health.js) | `/api/health`, `/api/matches`, `/balls`, `/simulate` (admin), `/predictions`, `/leaderboard`, `/chat`, `/ask`, `/summaries` |
| Simulator & Rules | [matchSimulator.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/simulator/matchSimulator.js), [cricketRules.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/simulator/cricketRules.js), [teams.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/simulator/teams.js), [winProbability.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/simulator/winProbability.js) | Serialized ball queue, distributed MongoDB lease lock, 200-ball cache, T20 scoring/extras/wickets/bowler 4-over cap, Mumbai ke Maharathi (`MM`) & Bangalore Blasters (`BB`), deterministic win probability estimate |
| WebSocket & Scale | [wsServer.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/ws/wsServer.js), [redisBus.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/realtime/redisBus.js) | `/ws` upgrade handler, replay-then-live buffering, 64 KB slow-client drop (`4408`), heartbeat pings, optional Redis Pub/Sub fan-out, seq-gap MongoDB healing |
| Predictions | [predictionService.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/predictions/predictionService.js), [predictionRules.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/predictions/predictionRules.js) | Over lock serialization, scoring (`+10` exact / `+3` adjacent), voiding unstarted/abandoned overs, crash recovery, ranked leaderboard query |
| Fan Chat | [chatService.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/chat/chatService.js), [moderation.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/chat/moderation.js) | Atomic 5 msg / 10s MongoDB sliding window, English/Hindi/Gujarati word list, prompt-injection-resistant LLM check (~1.5s budget) |
| AI Services | [llmClient.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/ai/llmClient.js), [quotaManager.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/ai/quotaManager.js), [commentaryService.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/ai/commentaryService.js), [askService.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/ai/askService.js), [inningsSummaryService.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/ai/inningsSummaryService.js) | Groq primary + Gemini fallback, daily quota reservation, watcher-gated ball commentary, fixed-intent Ask Q&A, 3-highlight innings summaries |

### Frontend (`client/src/`)
| Layer | File | Responsibility |
| :--- | :--- | :--- |
| App Shell & Router | [App.jsx](file:///d:/Maharshi/hack____/krikbuzz-live/client/src/App.jsx) | Client-side routing (`/`, `/matches/demo`, fallback "Match not found" for removed IDs), navbar Leaderboard jump, initial hydration + reconnect catch-up |
| State & Domain Logic | [matchState.js](file:///d:/Maharshi/hack____/krikbuzz-live/client/src/lib/matchState.js), [winProbability.js](file:///d:/Maharshi/hack____/krikbuzz-live/client/src/lib/winProbability.js), [teamTheme.js](file:///d:/Maharshi/hack____/krikbuzz-live/client/src/lib/teamTheme.js) | `matchReducer` (`INIT_MATCH`, `MERGE_BALLS`, `APPLY_BALL`, `APPLY_COMMENTARY`), dedupe by `seq`, both-innings `matchBalls` history (`MAX_MATCH_BALLS = 350`), client win probability mirror |
| Networking & Offline | [api.js](file:///d:/Maharshi/hack____/krikbuzz-live/client/src/lib/api.js), [useMatchSocket.js](file:///d:/Maharshi/hack____/krikbuzz-live/client/src/lib/useMatchSocket.js), [offlineCache.js](file:///d:/Maharshi/hack____/krikbuzz-live/client/src/lib/offlineCache.js), [pwa.js](file:///d:/Maharshi/hack____/krikbuzz-live/client/src/lib/pwa.js), [public/sw.js](file:///d:/Maharshi/hack____/krikbuzz-live/client/public/sw.js) | REST client with 401 expiry callback, StrictMode-safe WS auto-reconnect with `lastSeq`, offline localStorage snapshot (`demo`-only cleanup), service worker cache |
| Components | `components/*.jsx` | `ScoreboardCard`, `WinProbabilityBar`, `InningsSummaryCard`, `BallFeed`, `ScorecardPanel`, `PlayingXiPanel`, `LeaderboardPanel`, `PredictionPanel`, `AskPanel`, `ChatPanel`, `AuthModal`, `HomePage` |

---

## 3. Single-Writer Simulator & Distributed Lease

Only match `"demo"` is active (`GET /api/matches` returns `["demo"]`, and all unknown or historical synthetic IDs return HTTP `404` and WebSocket close code `4404`).

### Serialized Queue & Retention
1. Both the automatic timer (`2.5s` interval) and manual `POST /api/matches/demo/simulate` enqueue work onto `MatchSimulator`'s single promise chain (`_queue`). Concurrent admin clicks never interleave `seq` values.
2. When a match finishes (`all_out`, `overs_completed`, or `target_reached`), the next delivery advances `matchNumber` while `seq` keeps incrementing monotonically forever. Older balls beyond `maxRetainedMatches = 3` are pruned along with unused `InningsSummary` docs.

### Lease Ownership (`SimulatorLock`)
- Lease TTL is `2200 ms`, renewed every `733 ms` (`leaseMs / 3`).
- On `start()`, only the instance whose `ownerId` holds `{ matchId: "demo" }` with `leaseUntil > now` executes deliveries.
- **Admin simulate cannot bypass the lock:** if `POST /api/matches/demo/simulate` hits a standby instance, it refuses or hands off rather than writing outside the lease, and an `E11000` duplicate-key guard on `(matchId, seq)` acts as a final DB safety net.
- **Crash recovery:** if the bowling instance dies without releasing its lock, another instance acquires the expired lease within `<= 2.2s`, syncs state from MongoDB via `init({ updateEmittedSeq: false })`, emits any unbroadcast balls, and continues seamlessly.

---

## 4. WebSocket Delivery, Replay & Multi-Instance Scaling

```mermaid
sequenceDiagram
  participant C as Client Browser
  participant S as Server WS Hub (Standby or Owner)
  participant Cache as Recent Balls Cache (200)
  participant DB as MongoDB Atlas

  C->>S: Connect /ws?matchId=demo&since=S
  Note over S: Validate matchId ("demo"->4404) & since (bad->4400)
  Note over S: Register client in live Set immediately + mark buffering=true
  S->>Cache: getReplay("demo", S)
  alt within cache window
    Cache-->>S: cached balls > S
  else older than cache or uninitialized
    S->>DB: find({ matchId, seq: { $gt: S } }).sort({ seq: 1 })
    DB-->>S: db balls > S
  end
  S-->>C: Send replay balls (tracking lastSentSeq)
  Note over S: Flush buffered live balls with seq > lastSentSeq
  Note over S: Mark buffering=false (direct live streaming onward)
```

### Multi-Instance Mode (`REDIS_URL` Optional)
- **Single-instance / No Redis:** Standby instances poll MongoDB every `350 ms` via `syncFromDbIfBehind()` and emit missed balls into local WS clients. `syncFromDbIfBehind()` serializes concurrent callers and emits any advanced `seq` balls even if invoked from `GET /api/matches`.
- **Two+ instances with `REDIS_URL` (`G1`):**
  - The bowling instance publishes `ball`, `commentary`, `summary`, `chat`, and `leaderboard` events on `krikbuzz:events` via `RedisBus`.
  - Secondary instances forward incoming Redis events to their local WS sockets without extra DB polling while Redis is healthy.
  - **Gap healing:** If Pub/Sub drops a message (`incoming.seq > lastEmittedSeq + 1`), `wsServer` fetches the missing `(lastEmittedSeq .. incoming.seq)` range from MongoDB and delivers every ball in strict ascending order.
  - **Automatic Redis fallback & recovery:** If Redis disconnects, instances do not crash—they automatically fall back to MongoDB polling and reload recent chat upon Redis reconnection.

---

## 5. Predictions, Locks & Scoring Flow

1. **Lock Boundary (`POST /api/matches/:id/predictions`):**
   - Requires `Bearer` JWT (`401` if absent/invalid).
   - Valid inputs: `innings` (`1 | 2`), `over` (`1..20`), `bucket` (`"0-5" | "6-10" | "11+"`) (`400` otherwise).
   - Placement runs inside `simulator.enqueueTask(...)`, sharing the same serialization queue as `simulateNextBall()`. A prediction and the first ball of an over arriving concurrently cannot both win—if the ball ran first, the prediction gets `409`.
   - Uniqueness is also guaranteed by MongoDB's unique index on `(userId, matchId, matchNumber, innings, over)`.
   - Only the next upcoming over is open (including Innings 2 Over 1 / next match Over 1 once current innings ends or is on over 20).
2. **Scoring (`PredictionService`):**
   - Triggered asynchronously when an over completes (`legalBalls === 6` or `inningsEnded`).
   - Sums all runs + extras in that over: exact bucket `+10`, adjacent bucket `+3`, otherwise `0`.
   - Unstarted/abandoned overs when an innings ends early (`all_out` / `target_reached`) are marked `status: "void"`, `points: 0`.
   - Each prediction uses an atomic `findOneAndUpdate({ _id, status: "pending" }, ...)` so retries or `recoverUnscoredOvers()` on restart never double-score.
   - Emits `type: "leaderboard"` (no `seq`) over WebSocket when rankings change.

---

## 6. AI Grounding & Quota Architecture

All LLM features route through [llmClient.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/ai/llmClient.js) (Groq primary, Gemini fallback with hard timeouts) and [quotaManager.js](file:///d:/Maharshi/hack____/krikbuzz-live/server/src/ai/quotaManager.js), which reserves daily quota for **chat moderation** and **Ask** so live commentary or summaries cannot starve interactive features.

| Feature | Trigger | How Hallucination Is Prevented | Failure / Fallback Behavior |
| :--- | :--- | :--- | :--- |
| **Chat Moderation** | `POST /api/matches/:id/chat` | Two-stage: fast regex/phonetic word list (`en/hi/gu`) first, then LLM with message wrapped in `<fan_message>` tags (treated strictly as untrusted data). Normal cricket metaphors (*"killed that bowler"*) pass. | 1.5s timeout budget -> allows word-list-clean messages and logs warning (`422` only on confirmed abuse; `429` on >5 msgs/10s) |
| **AI Commentary** | Async on `ball` event (bowling instance only, watcher count > 0, no growing queue) | `validateCommentaryLine()` rejects scorelines (`120/3`), ungrounded numbers/run words, non-XI player names, or mismatched dismissal/extras. | Deterministic `buildTemplateCommentary(ball)` (`source: "template"`) |
| **Ask the Match** | `POST /api/matches/:id/ask` (`optionalAuth`, per-user + per-IP rate limit) | `isRefusableQuestion()` blocks prompt injections, unrelated topics, and winner/over predictions. LLM returns **only JSON intent** (`score`, `top_scorer`, `best_bowler`, `top_performers`, `player_stats`, `fours`, `sixes`, `target`, `required_rate`, `last_over`, `win_probability`, `refuse`). Code computes every number directly from stored `balls` for the requested match/innings (with `explicitInnings` priority for phrases like `"first inning's"`). | Deterministic regex/intent classifier answers common questions and computes stats cleanly when both LLMs fail or conservatively refuse |
| **Innings Summary** | Async on `inningsEnded` (bowling instance only, unique index guard + restart recovery) | Code computes final score and selects top batter, best bowler, and biggest over; LLM only phrases those 3 highlights. Validator enforces exact numbers, player names, and 3 highlights. | `buildTemplateInningsSummary()` (`source: "template"`) |

---

## 7. MongoDB Collections & Critical Indexes

| Collection | Key Fields | Critical Indexes |
| :--- | :--- | :--- |
| `users` | `name`, `email`, `passwordHash`, `role` (`fan \| admin`) | `{ email: 1 }` unique |
| `matches` | `matchId`, `matchNumber`, `status`, `teams` (Playing XI), `resultText` | `{ matchId: 1, matchNumber: 1 }` |
| `balls` | `matchId`, `seq`, `matchNumber`, `innings`, `over`, `ballInOver`, `isLegal`, runs/extras, `wicket`, `inningsEnded`, `commentary` | `{ matchId: 1, seq: 1 }` unique; `{ matchId: 1, matchNumber: 1, innings: 1, seq: 1 }` |
| `simulatorlocks` | `matchId`, `ownerId`, `leaseUntil` | `{ matchId: 1 }` unique |
| `predictions` | `userId`, `matchId`, `matchNumber`, `innings`, `over`, `bucket`, `status`, `points` | `{ userId: 1, matchId: 1, matchNumber: 1, innings: 1, over: 1 }` unique; `{ matchId: 1, status: 1, matchNumber: 1, innings: 1, over: 1 }` |
| `chatmessages` | `matchId`, `userId`, `name`, `text`, `createdAt` | Query index on `matchId`, `createdAt` |
| `chatratelimits` / `askratelimits` | `key`, `timestamps[]`, `lastGrantedToken` | Atomic MongoDB aggregation-pipeline `findOneAndUpdate` sliding window |
| `inningssummaries` | `matchId`, `matchNumber`, `innings`, `headline`, `highlights[3]`, `source` | `{ matchId: 1, matchNumber: 1, innings: 1 }` unique |
| `aiquotausages` | `dateKey`, category counters | Daily atomic counter document per UTC day |

---

## 8. Frontend State, Scorecard & Offline PWA

- **Hydration & Zero-Duplicate Sync:** `App.jsx` fetches `/api/matches`, `/api/matches/demo/balls?since=0`, `/leaderboard`, `/chat`, and `/summaries`, sets `lastSeqRef`, opens `/ws?matchId=demo&since=<lastSeq>`, and dedupes every incoming frame (`ball` by `seq`, `commentary` by `ballSeq`, `chat` by `id` + matching pending optimistic temp ID, `summary` by `(matchNumber, innings)`).
- **Both-Innings Scorecard:** `matchReducer` preserves up to `350` deliveries for the active `matchNumber` in `matchBalls` across Innings 1 and Innings 2 so fans can view **Both innings**, **1st Innings**, or **2nd Innings** at any point in `ScorecardPanel`.
- **Offline PWA (`public/sw.js` & `offlineCache.js`):**
  - Network-first HTML navigation + cache-first hashed static assets (`dist/assets/*`), updating `CACHE_VERSION` per Vite build and pruning stale non-precache URLs (such as removed match paths) on service worker `activate`.
  - Auth routes and requests with `Authorization` headers are never cached by `sw.js`.
  - `localStorage` snapshots store only `"demo"` state (`purgeRemovedMatchCaches()` cleans any old keys) and render a clear `Offline • Saved <time>` indicator while disabling Predictions, Fan Chat, Ask, and Admin simulate until reconnect triggers `syncMissedBalls()`.

---

## 9. Key Architectural Trade-Offs

| Decision | Chosen Approach | Trade-Off / Why |
| :--- | :--- | :--- |
| **Single Simulator Coordination** | MongoDB TTL lease (`SimulatorLock`, 2.2s lease) | Zero extra infrastructure (`ZooKeeper`/`etcd`) needed on Render free tier; brief <=2.2s pause on hard crash before another instance takes over. |
| **Horizontal Scaling (`G1`)** | Optional `REDIS_URL` Pub/Sub + MongoDB polling fallback | Works identically on 1 free Render instance without Redis, yet scales across multi-node WS servers with seq-gap healing when `REDIS_URL` is set. |
| **WS Replay Storage** | 200-ball per-instance memory cache + Atlas fallback | Eliminates repeated DB queries on simultaneous 50-client connects; cold `since=0` older than 200 balls hits MongoDB. |
| **Prediction Lock Atomicity** | Shared in-memory promise queue (`MatchSimulator._queue`) + unique MongoDB index | Prevents concurrent ball/prediction races without distributed 2-phase locks; assumes all mutations route through the queue on the lease owner. |
| **AI Hallucination Control** | Server-computed stats + JSON-only intent / strict output validators + template fallback | Gives grounded zero-hallucination numbers; sacrifices open-ended conversational prose outside the 11 supported cricket intents. |
| **Web Push Transport & Safety** | `web-push` VAPID + `TTL: 60` + browser host allowlist (`fcm` / `apple` / `mozilla` / `windows`) | Blocks SSRF and stale post-restart alerts; requires iOS Safari users to install the PWA to Home Screen first. |

---

## 10. Scaling Considerations (At 100,000 Fans)

1. **WebSocket Edge Fan-Out:** A single Node process hits OS file-descriptor limits and TLS CPU saturation well before 100k concurrent sockets. Horizontal WS pods behind a sticky-free L4/L7 load balancer connected via `RedisBus` scale connections horizontally.
2. **Rate-Limit Hot Documents:** Under heavy fan bursts, MongoDB sliding-window `findOneAndUpdate` on `ChatRateLimit` / `AskRateLimit` becomes write-bound; moving counters to Redis Lua scripts / `INCR` + `EXPIRE` removes Atlas write pressure.
3. **Cold Replay Cache:** Serving `GET /api/matches/demo/balls?since=0` from Redis/CDN edge cache prevents redundant Atlas reads when thousands of fans join simultaneously at toss or innings break.
