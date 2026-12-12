# CareerNest Backend — Architecture & Learning Map

Welcome to the CareerNest backend! If you are learning full-stack backend development from scratch, **read this folder in the numbered order below**. Every layer has one clear job, and request traffic flows cleanly downward:

```text
HTTP Request ──▶ routes/ ──▶ middlewares/ ──▶ controllers/ ──▶ services/ ──▶ PostgreSQL (Prisma) / Redis / BullMQ
```

---

## 📂 Folder-by-Folder Map

| Folder / File | Single Responsibility | Read When Learning... |
|---|---|---|
| [`src/server.ts`](./src/server.ts) & [`src/bootstrap.ts`](./src/bootstrap.ts) | Entry point that binds port `0.0.0.0:$PORT`, attaches Socket.IO, starts BullMQ, and warms Redis non-fatally | How a Node.js backend boots and shuts down safely |
| [`src/app.ts`](./src/app.ts) | Express 5 middleware pipeline (`helmet`, `cors`, `json`, `morgan`, rate limiters) + router mounting + `/api/health` | How HTTP requests enter Express and get routed |
| [`prisma/schema.prisma`](./prisma/schema.prisma) & [`prisma/migrations/`](./prisma/migrations) | PostgreSQL table definitions, foreign keys, composite indexes, and `@@unique` constraints | Relational database modeling with Prisma ORM |
| [`src/config/`](./src/config) | Long-lived infrastructure clients: Prisma singleton, Redis client (+ optional read pool), BullMQ queue, Google OAuth Passport, Socket.IO gateway | Connecting to external databases, caches, and WebSockets |
| [`src/middlewares/`](./src/middlewares) | Reusable Express gatekeepers (`verifyToken`, `requireRole`, `authRateLimiter`, `globalRateLimiter`, `uploadResumeOptional`) | Authentication guards, RBAC, rate limiting, file validation |
| [`src/routes/`](./src/routes) | URL-to-controller mappings (`/api/auth`, `/api/student`, `/api/jobs`, `/api/eligibility`, `/api/chat`, `/api/notifications`) | REST endpoint design and Express route ordering rules |
| [`src/controllers/`](./src/controllers) | HTTP request handlers: validate inputs, call services/DB, catch database constraint errors, return status codes (`200`, `201`, `202`, `400`, `403`, `409`) | Writing clean REST endpoints and handling HTTP responses |
| [`src/services/`](./src/services) | Pure business logic reusable across controllers & workers (scoring algorithm, Redis gzip caching, HMAC upload security, Gemini parsing, email notifications) | Separating domain logic from HTTP boilerplate |
| [`src/workers/`](./src/workers) | Background BullMQ worker ([`resumeParser.worker.ts`](./src/workers/resumeParser.worker.ts)) running heavy Cloudinary downloads, PDF parsing, and Gemini AI off the main request path | Async message queues, retries, and background workers |
| [`src/types/`](./src/types) | Global TypeScript augmentation (`express.d.ts` adding `req.user` to Express `Request`) | How TypeScript tracks authenticated user metadata |
| [`tests/`](./tests) | 6 offline test suites (`34` tests) mocking DB/external APIs via Node's native test runner | Writing fast, deterministic unit & integration tests |
| [`benchmarks/`](./benchmarks) | Real Postgres/Redis/Socket.IO load and concurrency verification scripts + saved JSON reports | Measuring latency (`p50`/`p95`), concurrency, and SQL query plans |

---

## 🧭 Recommended Beginner Reading Order (`#1` → `#12`)

1. **[`src/server.ts`](./src/server.ts)** & **[`src/bootstrap.ts`](./src/bootstrap.ts)** — See how HTTP + Socket.IO share one port and boot cleanly even if Redis is slow.
2. **[`src/app.ts`](./src/app.ts)** — Learn why middleware order matters (`helmet` → `cors` → `json` → rate limiters → routers).
3. **[`prisma/schema.prisma`](./prisma/schema.prisma)** — Understand all 8 tables (`User`, `StudentProfile`, `RecruiterProfile`, `Job`, `Application`, `Conversation`, `ChatMessage`, `Notification`).
4. **[`src/middlewares/auth.middleware.ts`](./src/middlewares/auth.middleware.ts)** — Understand how Bearer JWTs work (`verifyToken`) and how role permissions are blocked (`requireRole`).
5. **[`src/routes/auth.routes.ts`](./src/routes/auth.routes.ts)** & **[`src/controllers/auth.controller.ts`](./src/controllers/auth.controller.ts)** — Signup (`bcrypt` hashing), timing-safe Login, and single-use Redis Google OAuth exchange codes.
6. **[`src/config/redisClient.ts`](./src/config/redisClient.ts)** & **[`src/services/jobCache.service.ts`](./src/services/jobCache.service.ts)** — Learn cache-aside, gzip payload caching, singleflight miss coalescing, and fail-open DB fallback.
7. **[`src/routes/job.routes.ts`](./src/routes/job.routes.ts)** & **[`src/controllers/job.controller.ts`](./src/controllers/job.controller.ts)** — Express static-before-param routing, ownership checks, and shortlisting side effects.
8. **[`src/services/matcher.service.ts`](./src/services/matcher.service.ts)** & **[`src/controllers/eligibility.controller.ts`](./src/controllers/eligibility.controller.ts)** — Deterministic in-memory scoring (`70%` skills / `15%` CGPA / `15%` exp) + `@@unique` duplicate prevention (`P2002` → `409`).
9. **[`src/services/resumeUploadSecurity.service.ts`](./src/services/resumeUploadSecurity.service.ts)** & **[`src/controllers/student.controller.ts`](./src/controllers/student.controller.ts)** — Signed direct-to-Cloudinary uploads + HMAC `uploadToken`s + deterministic `HTTP 202` BullMQ enqueue.
10. **[`src/workers/resumeParser.worker.ts`](./src/workers/resumeParser.worker.ts)** & **[`src/services/llm.service.ts`](./src/services/llm.service.ts)** — Worker metadata check, SSRF-safe download (`api.cloudinary.com` fallback), `%PDF-` firewall, `UnrecoverableError`, and Gemini structured parsing.
11. **[`src/config/socketServer.ts`](./src/config/socketServer.ts)** & **[`src/controllers/chat.controller.ts`](./src/controllers/chat.controller.ts)** — WebSocket JWT handshake, participant-checked rooms/presence, and Prisma `$transaction` chat idempotency.
12. **[`tests/`](./tests)** — See how every subsystem is verified offline in seconds.

---

## 🔄 End-to-End Request Traces

- **Student Applies to Job (`POST /api/eligibility/apply/:jobId`):**
  `app.ts` → `eligibility.routes.ts` (`verifyToken` + `requireRole(['STUDENT'])`) → `eligibility.controller.ts` (`calculateMatchScore`, `prisma.application.create` catching `P2002` duplicate key → `409`) → `jobCache.service.ts` (`invalidateJobCaches`) → `notification.service.ts` (email) + `socketServer.ts` (`emitToUser` notification).
- **Student Uploads Resume (`GET /resume-signature` → Cloudinary CDN → `POST /resume` → Worker):**
  `student.controller.ts` (`issueSignedUploadIntent`) → Browser uploads directly to Cloudinary → `POST /api/student/resume` validates HMAC `uploadToken`, derives deterministic BullMQ `jobId`, returns **`HTTP 202`** → `resumeParser.worker.ts` downloads & inspects binary `%PDF-` bytes → `llm.service.ts` (Gemini) → Postgres `StudentProfile` update → Socket.IO `resume:parsed`.
- **Recruiter & Student Chat (`POST /api/chat/conversations/:id/messages`):**
  `chat.routes.ts` (`verifyToken`) → `chat.controller.ts` validates `tempId`/`clientMsgId`, inserts `ChatMessage` + updates `Conversation` + creates `Notification` atomically inside `prisma.$transaction`, then emits Socket.IO `chat:message` strictly after commit (`P2002` returns `200 deduplicated` or `409 conflict`).

---

## ⚙️ Common Commands

```bash
npm run dev              # Start API + Socket.IO + BullMQ worker with hot reload (tsx watch)
npm run build            # Compile TypeScript -> dist/
npm test                 # Run all 6 offline test suites (34 tests, no DB/Redis required)
npx prisma validate      # Validate prisma/schema.prisma syntax
npx prisma migrate deploy # Apply database migrations cleanly
```
