# CareerNest Verification & Benchmark Suites

Reproducible performance and concurrency verification harnesses for the core CareerNest claims.

> **Note:** Latest reproducible JSON reports are committed under [`backend/benchmarks/results/`](./results/) so benchmark outputs can be inspected directly alongside each harness.

## Suites

| Script | What It Verifies & Measures | External Dependencies |
|---|---|---|
| `auth-db-matcher.bench.ts` | Single-use Redis OAuth code exchange + 5x replay race, JWT/RBAC (`STUDENT` / `RECRUITER` / `ADMIN`), 25x simultaneous `POST /api/eligibility/apply/:jobId` constraint protection, PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` composite index plans, and `calculateMatchScore` across 10,000 synthetic pairs (10 iterations) | PostgreSQL + Redis (seeds isolated `__audit_v_*` rows and cleans them up in `finally`) |
| `job-feed.bench.ts` | Autocannon (`c=1` and `c=10`, 5 repeated runs each) comparing uncached PostgreSQL vs gzip-compressed Redis cache (`poolSize = 1` vs `poolSize = 4`), `Accept-Encoding: gzip` no-double-compression verification, cache invalidation epoch checks, singleflight 10-way miss coalescing, and Redis outage fallback | PostgreSQL + Redis (seeds isolated `__audit_p2_*` rows and cleans them up in `finally`) |
| `resume-enqueue.bench.ts` | HMAC `uploadToken` signature checks, deterministic BullMQ `jobId` 5x concurrent deduplication, `POST /api/student/resume` HTTP `202` latency (`n=15` + internal stage timings), worker Cloudinary metadata/SSRF/PDF validation firewall (`0` Gemini calls on invalid PDFs), exponential retries (`attempts: 3`, `3s -> 6s`), status polling, and Socket.IO completion/failure events | PostgreSQL + Redis (external Cloudinary & Gemini calls mocked cleanly; zero paid API usage) |
| `socketio-2000.bench.ts` + `socketio-worker.ts` | Spawns 4 child Node.js client processes (500 WebSocket clients each = 2,000 concurrent connections) against a single JWT-authenticated Socket.IO server on `127.0.0.1`, fans out 30 `chat:typing -> chat:peer_typing` broadcasts, and verifies 60,000/60,000 exact deliveries + p50/p95/p99 latency | Self-contained (`127.0.0.1` loopback, no DB/Redis required) |

## Running Locally

From `backend/`:

```bash
# 1. Socket.IO 2,000-client loopback benchmark (offline/local)
npx tsx benchmarks/socketio-2000.bench.ts

# 2. Auth, RBAC, 25x application concurrency, PG EXPLAIN plans, & 10k matcher
npx tsx benchmarks/auth-db-matcher.bench.ts

# 3. Job-feed Autocannon & Redis pool evaluation
npx tsx benchmarks/job-feed.bench.ts

# 4. Resume enqueue API & BullMQ worker retry/firewall verification
npx tsx benchmarks/resume-enqueue.bench.ts
```

For fast offline CI unit tests (`39` tests total with zero database, Redis, Cloudinary, or Gemini network calls), run `npm test` inside `backend/` (`34` tests) and `frontend/` (`5` tests).
