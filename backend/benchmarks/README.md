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

## Check the code without running a benchmark

From `backend/`, install dependencies and generate Prisma Client as described in the [setup guide](../../README.md#-local-setup-guide). Then run the following command.

```bash
npx tsc --noEmit -p tsconfig.benchmarks.json
```

The normal build checks only `src/`. [The benchmark configuration](../tsconfig.benchmarks.json) also includes the five TypeScript files here. It inherits the same strict checks and writes no JavaScript. A changed import or function signature can surface here even when the application builds successfully.

## Run a benchmark

Use a separate development database and Redis instance. The database-backed scripts write test records and can clear shared job cache keys. The socket test runs on the local computer and opens 2,000 connections. Run only the script you need from `backend/`.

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

For routine offline checks, run `npm test` in each project folder. The saved numbers in [results](./results/) come from separate benchmark runs.
