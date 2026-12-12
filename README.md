<div align="center">

# CareerNest

**Full-Stack Campus Placement & Recruitment Platform with Async AI Resume Parsing, High-Throughput Redis Caching, and Real-Time Chat**

[![CareerNest CI](https://img.shields.io/github/actions/workflow/status/harshu06969o/Career-Nest/ci.yml?branch=main&style=for-the-badge&logo=githubactions&logoColor=white&label=CI)](https://github.com/harshu06969o/Career-Nest/actions/workflows/ci.yml)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16+-336791?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Prisma ORM](https://img.shields.io/badge/Prisma-6.x-2D3748?style=for-the-badge&logo=prisma&logoColor=white)](https://www.prisma.io)
[![Redis](https://img.shields.io/badge/Redis-Upstash-DC382D?style=for-the-badge&logo=redis&logoColor=white)](https://upstash.com)
[![BullMQ](https://img.shields.io/badge/BullMQ-6.x-FF4F81?style=for-the-badge&logo=redis&logoColor=white)](https://bullmq.io)
[![Socket.io](https://img.shields.io/badge/Socket.io-4.x-010101?style=for-the-badge&logo=socket.io&logoColor=white)](https://socket.io)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x%2F6.x-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Google Gemini](https://img.shields.io/badge/Gemini-3.1_Flash_Lite-4285F4?style=for-the-badge&logo=google&logoColor=white)](https://ai.google.dev)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4.x-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white)](https://tailwindcss.com)

CareerNest connects **Students**, **Recruiters**, and **Campus Placement Admins** in one end-to-end recruitment platform. Students upload PDF resumes (parsed asynchronously by BullMQ + Google Gemini), get ranked against active jobs deterministically in memory, apply under strict database duplicate protection, and chat live with recruiters once shortlisted.

<p align="center">
  <a href="#-interface-overview">Screenshots</a> •
  <a href="#-how-careernest-works">How It Works</a> •
  <a href="#-system-architecture">Architecture</a> •
  <a href="#-engineering-deep-dive">Deep Dive</a> •
  <a href="#-database-schema--erd">Database</a> •
  <a href="#-rest-api--websocket-contracts">API & Socket Contracts</a> •
  <a href="#-verified-benchmarks--testing">Benchmarks & Tests</a> •
  <a href="#-local-setup-guide">Local Setup</a>
</p>

</div>

---

## 📸 Interface Overview

| | |
|:---:|:---:|
| ![Landing Page](screenshots/landing.png) <br /> **Landing Portal** — Role-based onboarding and platform overview | ![Auth Page](screenshots/auth-login.png) <br /> **Authentication** — Email/password credentials and Google OAuth 2.0 SSO |
| ![Student Dashboard](screenshots/student-dashboard.png) <br /> **Student Dashboard** — Personalized match scores, direct resume upload, and application tracking | ![Recruiter Dashboard](screenshots/recruiter-dashboard.png) <br /> **Recruiter Dashboard** — AI-extracted job criteria and ranked applicant review |
| ![Skill Gap Analysis](screenshots/student-dashboard-bottom.png) <br /> **Skill Gap Breakdown** — Deterministic skill matching and missing skill feedback | ![Admin Panel](screenshots/admin-dashboard.png) <br /> **Admin Overview** — Campus-wide job, student, and application metrics |

---

## 🧭 How CareerNest Works (User Flows)

CareerNest models three distinct roles under a shared PostgreSQL + Redis + Socket.IO backend:

1. **Students (`STUDENT`)**
   - Sign up via email/password or **Google OAuth 2.0** (picking role and academic details on `/auth/setup` for first-time OAuth logins).
   - Upload a PDF resume directly from the browser to **Cloudinary CDN** using a short-lived HMAC-signed `uploadToken`.
   - Express immediately validates the signature and returns **HTTP `202 Accepted`**, while a **BullMQ worker** validates the uploaded binary PDF, extracts text, calls **Google Gemini (`gemini-3.1-flash-lite`)** to populate structured skills, CGPA, projects, and experience, saves the verified `resumeUrl` to PostgreSQL, and pushes a live Socket.IO event (`resume:parsed`) to refresh the dashboard.
   - Browse the cached job feed (`GET /api/jobs`) or ranked matches (`GET /api/eligibility/matches`), see exact skill gaps, apply to qualifying roles (`matchScore >= 50%`), and receive email + live status updates.
   - Once shortlisted (`SHORTLISTED`), a private 1-on-1 real-time chat channel opens automatically with the recruiter.

2. **Recruiters (`RECRUITER`)**
   - Paste an unstructured job description (`POST /api/jobs`); Gemini runs **once at creation** to extract `requiredSkills`, saving structured criteria in PostgreSQL and invalidating the Redis job-feed cache.
   - Review applicants for each job sorted descending by `matchScore` (`GET /api/jobs/:jobId/applicants`).
   - Shortlist or reject candidates (`PATCH /api/jobs/applications/:id/status`); shortlisting atomically provisions a 1-on-1 `Conversation` and alerts the student over Socket.IO.

3. **Placement Cell Admins (`ADMIN`)**
   - Protected registration (`ADMIN_SECRET` verification; blocked on public OAuth onboarding).
   - Full platform analytics (`GET /api/jobs/admin-stats`) plus administrative oversight across recruiter postings (`RECRUITER` + `ADMIN` routes).

---

## ⚡ System Architecture

```mermaid
flowchart TB
    subgraph Client["Frontend (React 19 + TypeScript + Vite + Tailwind CSS 4)"]
        UI["Role Dashboards\n(Student / Recruiter / Admin)"]
        State["Zustand Stores\n(useAuthStore, useChatStore)"]
        ChatUI["Optimistic LiveChatDrawer\n(tempId Deduplication + Retry)"]
        Audio["Web Audio API Chime\n(Synthesized D5 to A5 Tone)"]
    end

    subgraph Edge["External Edge & AI"]
        Cloudinary["Cloudinary Raw CDN\n(Direct Browser PDF Upload)"]
        GoogleOAuth["Google OAuth 2.0\n(Passport Strategy)"]
        Gemini["Google Gemini 3.1 Flash Lite\n(Schema-Locked JSON Output)"]
        SMTP["SMTP / Optional Twilio\n(Fire-and-Forget Alerts)"]
    end

    subgraph Gateway["Backend Gateway (Node.js + Express 5 + Socket.IO)"]
        REST["REST API\n(Helmet, CORS, Split Rate Limiters, JWT & RBAC)"]
        WS["Socket.IO Server\n(JWT Handshake, DB Room AuthZ, Scoped Presence)"]
        Matcher["In-Memory Matcher\n(70% Skills, 15% CGPA, 15% Exp)"]
    end

    subgraph AsyncData["Persistence, Cache & Queue Mesh"]
        Postgres[("PostgreSQL (Prisma 6)\nComposite Indexes, Unique Constraints, Transactions")]
        Redis[("Redis\nPersistent TLS Client, Gzip Cache, OAuth Codes, BullMQ Broker")]
        Worker["BullMQ Worker (Concurrency: 5)\nMetadata + SSRF Download + PDF Firewall -> Gemini"]
    end

    UI --> State --> REST
    UI -->|"1. Signed Upload"| Cloudinary
    UI -->|"2. Submit publicId + uploadToken"| REST
    UI <-->|"Authenticated WebSockets"| WS
    WS --> Audio

    REST -->|"Google Redirect + Single-Use Code"| GoogleOAuth
    REST --> Postgres
    REST <-->|"Gzip Cache / Epoch Guard / OAuth Codes"| Redis
    REST --> Matcher
    REST -->|"Enqueue Deterministic Job ID (HTTP 202)"| Redis

    Worker -->|"3. Fetch Metadata & Stream <= 5 MB"| Cloudinary
    Worker -->|"4. Validate %PDF- + pdf-parse First"| Gemini
    Worker -->|"5. Save Verified URL & Skills"| Postgres
    Worker -.->|"emit('resume:parsed')"| WS

    REST -.->|"After $transaction Commit"| WS
    REST -.->|"Non-Blocking Email"| SMTP
```

---

## 🔧 Engineering Deep Dive

### 1. Fast & Hardened Resume Ingestion Pipeline (`HTTP 202` + Worker Firewall)

Routing 5 MB PDF uploads through Express and waiting synchronously for Cloudinary metadata, PDF parsing, and LLM extraction bloats API latency (`~1.46 s` median when validation lived in the HTTP request). CareerNest separates **fast admission** from **deep binary verification**:

1. **Signed Upload Intent (`GET /api/student/resume-signature`):** Express issues both a Cloudinary upload signature scoped to `careernest_resumes/resume_<userId>_...pdf` and a server-signed **HMAC-SHA256 `uploadToken`** bound to `{ userId, expectedPublicId, nonce, exp }` (computed locally in `< 0.1 ms` with zero Redis/DB calls).
2. **Direct Browser-to-CDN Upload:** The browser streams the PDF directly to Cloudinary CDN (`raw` resource type), never touching Express RAM.
3. **Sub-200 ms Admission (`POST /api/student/resume`):** Express verifies `uploadToken` via canonical UTF-8 `crypto.timingSafeEqual`, checks user ownership and `publicId` parity, derives a **deterministic BullMQ `jobId`** from the token's `nonce` (`resume-<sha256(nonce)>`), and returns **HTTP `202 Accepted` (`191 ms` median, `213 ms` p95)**. Duplicate concurrent submissions carrying the same `uploadToken` collapse cleanly to one queue job (job retention `age: 86,400s` exceeds the 15-minute token TTL with no count-based premature eviction).
4. **Worker Security Firewall (`resumeParser.worker.ts`):** Before Gemini ever runs, the BullMQ worker:
   - Fetches authoritative asset metadata from Cloudinary (`resource_type === 'raw'`, exact `publicId`, `0 < bytes <= 5 MB`).
   - Downloads strictly from pinned Cloudinary origins (`https://res.cloudinary.com/<cloudName>/raw/upload/...`, with signed `https://api.cloudinary.com/v1_1/<cloudName>/raw/download` fallback when CDN PDF ACL blocks return `HTTP 401`/`403`) using `redirect: 'manual'`, `15s` timeout, and a cumulative `5 MB` streaming byte limit.
   - Verifies genuine `%PDF-` header bytes and structural `pdf-parse` integrity (`>= 1` readable page, `>= 20` extracted text chars).
   - Rejects spoofed HTML, wrong asset types, corrupt PDFs, or empty scans immediately via BullMQ **`UnrecoverableError`** (zero wasted retries, **zero Gemini calls**), emits `resume:parse-failed`, and only persists `resumeUrl` to PostgreSQL once validation and Gemini extraction succeed.
5. **Transient Retries & Fallback Polling:** Genuine transient failures (e.g., Gemini HTTP 429 rate limits) retry automatically via BullMQ (`attempts: 3` = 1 initial + 2 retries with `3,000 ms` exponential backoff), while the frontend receives `resume:parsed` over Socket.IO with a 3-second polling fallback on `GET /api/student/resume-status/:jobId`.

### 2. High-Throughput Job Feed (`GET /api/jobs`: PostgreSQL Composite Indexes + Gzip Redis Cache)

- **Sort-Free PostgreSQL Composite Indexes:** Migration `20261206133000_add_composite_indexes` replaces single-column indexes with exact query-aligned composite indexes:
  - `jobs("isActive", "createdAt" DESC)` (`jobs_isActive_createdAt_idx`)
  - `jobs("recruiterId", "createdAt" DESC)` (`jobs_recruiterId_createdAt_idx`)
  - `applications("jobId", "matchScore" DESC)` (`applications_jobId_matchScore_idx`)
  Live `EXPLAIN (ANALYZE, BUFFERS)` confirms `Index Scan` with **zero `Sort` nodes** (`0.04–0.14 ms` DB planner execution).
- **Gzip Cache Storage + Prebuilt Envelope Buffers (`jobCache.service.ts`):**
  - Instead of storing `~95 KB` raw JSON strings and re-parsing/re-stringifying on every hit, Redis stores a **gzip-compressed** prebuilt envelope buffer (`jobs:all` = **`5,902 bytes` vs `95,162 bytes` uncompressed — `93.8%` reduction**).
  - Clients sending `Accept-Encoding: gzip` receive the compressed buffer directly (`Content-Encoding: gzip`, `Vary: Accept-Encoding`, zero double compression); uncompressed clients get a single native `zlib.gunzip` pass without `JSON.parse()` or `JSON.stringify()`.
- **Empirically Tuned Persistent Redis Client (`redisClient.ts`):** Uses `REDIS_READ_POOL_SIZE=1` by default (configurable `1..8`, with `keepAlive: 15_000`, `enableReadyCheck: false`, and `commandTimeout: 1_000`) after A/B benchmarks showed a single pipelined TLS connection achieved **`98.50 req/s`** (`0` fallbacks) vs `88.25 req/s` (`20` fallbacks) with `poolSize=4` against Upstash TLS.
- **Singleflight Coalescing & Epoch Stale-Fill Protection:**
  - Concurrent cold misses collapse into **one PostgreSQL query** (`inFlightDbRefill`).
  - Mutations (`POST/PATCH/DELETE /api/jobs`, `POST /api/eligibility/apply/:jobId`) execute an atomic Redis `MULTI` (`INCR jobs:epoch` + `DEL jobs:all`). A conditional Lua fill script (`CONDITIONAL_SETEX_LUA`) aborts writing a slow DB refill if `jobs:epoch` incremented mid-flight.
  - On Redis outage or timeout, `safeRedisGetBuffer` fails open cleanly to PostgreSQL with HTTP `200`.

### 3. Deterministic Candidate-Job Matching & Duplicate Concurrency Safety

The matching engine (`matcher.service.ts`) computes candidate eligibility synchronously in Node.js memory with zero per-match LLM API calls:

$$\text{Match Score} = \text{round}\Big( 100 \times \big( 0.70 \times S_{\text{skills}} + 0.15 \times S_{\text{cgpa}} + 0.15 \times S_{\text{exp}} \big) \Big)$$

- **Skill Recall ($S_{\text{skills}} \in [0, 1]$, 70% weight):** Measures fraction of job-required skills covered by the candidate (`matched / required`, or `1.0` when a job specifies no required skills) after canonical normalization via `SKILL_ALIASES` (e.g., `ts` -> `typescript`, `k8s` -> `kubernetes`, `postgres` -> `postgresql`, `dsa` -> `data structures and algorithms`). Uses recall rather than Jaccard similarity so candidates are never penalized for knowing extra skills.
- **CGPA Score Component ($S_{\text{cgpa}} \in \{0, 1\}$, 15% weight):** Awards `1.0` if `minCgpa <= 0` or `student.cgpa >= minCgpa`, otherwise `0.0`. Importantly, CGPA is a weighted component, not a hard standalone gate — candidates below `minCgpa` can still clear the **`APPLY_THRESHOLD = 50%`** minimum application threshold if their skills and experience score strongly.
- **Experience Score Component ($S_{\text{exp}} \in [0, 1]$, 15% weight):** Scales proportionally as $\min(\max(\text{exp}_{\text{candidate}}, 0) / \text{minExp}_{\text{job}}, 1)$ (or `1.0` when `minExp == 0`).
- **Pre-Normalized Batch Mode:** `prepareStudentMatcher` builds the student's `Set<string>` once before ranking all active jobs in `GET /api/eligibility/matches`.
- **Database-Level Duplicate Prevention:** `Application` enforces a compound PostgreSQL `UNIQUE INDEX` on `("studentId", "jobId")` (`applications_studentId_jobId_key`). Under simultaneous application bursts, Postgres atomically raises `23505` / Prisma `P2002`, which `checkAndApply` maps cleanly to **HTTP `409 Conflict`**.

### 4. Real-Time Idempotent Chat, Authorized Presence & Optimistic UI

```mermaid
sequenceDiagram
    participant UI as Frontend (LiveChatDrawer)
    participant API as Express (/api/chat)
    participant PG as PostgreSQL ($transaction)
    participant WS as Socket.IO Gateway

    UI->>UI: Render message immediately with tempId (status: "sending")
    UI->>API: POST /messages { content, tempId }
    API->>PG: Begin $transaction (ChatMessage + Conversation + Notification)
    alt Duplicate tempId with SAME content
        PG-->>API: P2002 caught -> return existing message (HTTP 200 deduplicated)
    else Duplicate tempId with DIFFERENT content
        PG-->>API: P2002 caught -> reject conflict (HTTP 409)
    else First Commit Succeeds
        PG-->>API: Commit complete
        API->>WS: Emit chat:message (conversation:<id>) & notification:new (user:<id>)
        API-->>UI: HTTP 201 { data, tempId }
        UI->>UI: Reconcile tempId -> persisted DB id (status: "sent")
    end
```

- **Strict Client ID Validation & Conflict Protection (`chat.controller.ts`):** Every `POST /api/chat/conversations/:conversationId/messages` request requires a valid string `tempId` or `clientMsgId` (`<= 100` chars; missing, conflicting, empty, numeric, or oversized IDs fail with **HTTP `400`**). Uniqueness is backed by compound `UNIQUE INDEX` `("conversationId", "senderId", "clientMsgId")`, returning `200` on matching retries and `409` if someone reuses an ID with altered message text.
- **Atomic Persistence Before Broadcast:** `ChatMessage` insertion, `Conversation.updatedAt` update, and `Notification` creation execute inside a single `prisma.$transaction`. Socket.IO broadcasts fire **strictly after commit**, eliminating phantom broadcasts if any DB write fails.
- **Race-Safe Optimistic Frontend (`chatMessageUtils.ts` + `LiveChatDrawer.tsx`):** Deduplicates HTTP response + Socket.IO `chat:message` regardless of arrival order, prevents a late HTTP timeout from downgrading an already Socket-delivered `'sent'` message to `'failed'`, preserves retry with the same `tempId`, and isolates pending/failed drafts per `conversationId`.
- **Socket.IO Authorization & Scoped Presence (`socketServer.ts`):**
  - Verifies JWT in handshake middleware (`io.use`).
  - Validates entity IDs (`/^[A-Za-z0-9_-]{1,128}$/`) and verifies PostgreSQL `Conversation` participation on `chat:join`, `chat:typing`, `chat:mark_read`, and `presence:query` (`403` on unauthorized peers).
  - Emits `presence:update` strictly to `presence:<userId>` when active sockets transition `0 -> 1` or `N -> 0`, and cleans up subscriptions on `presence:unsubscribe` and `disconnect`.
- **Zero-Asset Notification Audio (`NotificationBell.tsx`):** Synthesizes an audible chime (`D5 587.33 Hz -> A5 880 Hz`) via the browser **Web Audio API**.

---

## 🗄️ Database Schema & ERD

Managed via **PostgreSQL** and **Prisma ORM** (`backend/prisma/migrations/` — 4 versioned migrations).

```mermaid
erDiagram
    User ||--o| StudentProfile : "has (1:1)"
    User ||--o| RecruiterProfile : "has (1:1)"
    User ||--o{ Job : "creates (1:N)"
    User ||--o{ ChatMessage : "sends (1:N)"
    User ||--o{ Notification : "receives (1:N)"

    Job ||--o{ Application : "receives (1:N)"
    StudentProfile ||--o{ Application : "submits (1:N)"

    Application ||--o| Conversation : "unlocks on SHORTLISTED (1:1)"
    Conversation ||--o{ ChatMessage : "contains (1:N)"

    User {
        string id PK
        string email UK
        string passwordHash
        string googleId UK
        enum role "STUDENT | RECRUITER | ADMIN"
        datetime createdAt
        datetime updatedAt
    }

    StudentProfile {
        string id PK
        string userId FK,UK
        string firstName
        string lastName
        string college
        string resumeUrl
        string[] parsedSkills
        float cgpa
        float experienceYears
    }

    RecruiterProfile {
        string id PK
        string userId FK,UK
        string companyName
        string designation
    }

    Job {
        string id PK
        string recruiterId FK
        string title
        string description
        string[] requiredSkills
        float minCgpa
        float minExperience
        boolean isActive
        datetime createdAt
    }

    Application {
        string id PK
        string studentId FK
        string jobId FK
        float matchScore
        enum status "PENDING | SHORTLISTED | REJECTED"
        datetime appliedAt
    }

    Conversation {
        string id PK
        string applicationId FK,UK
        string recruiterId FK
        string studentId FK
        datetime createdAt
        datetime updatedAt
    }

    ChatMessage {
        string id PK
        string conversationId FK
        string senderId FK
        string clientMsgId "Nullable for legacy rows; required on new API sends"
        string content
        boolean isRead
        datetime readAt
        datetime createdAt
    }

    Notification {
        string id PK
        string userId FK
        enum type "SHORTLISTED | REJECTED | NEW_APP | CHAT | ANNOUNCEMENT"
        string title
        string message
        string linkUrl
        boolean isRead
        datetime createdAt
    }
```

### Key Indexes & Constraints
- `jobs`: `@@index([recruiterId, createdAt(sort: Desc)])`, `@@index([isActive, createdAt(sort: Desc)])`
- `applications`: `@@unique([studentId, jobId])`, `@@index([jobId, matchScore(sort: Desc)])`
- `conversations`: `@@unique([applicationId])`, `@@index([recruiterId])`, `@@index([studentId])`
- `chat_messages`: `@@unique([conversationId, senderId, clientMsgId])`, `@@index([conversationId, createdAt])`
- `notifications`: `@@index([userId, isRead])`

---

## 📚 REST API & WebSocket Contracts

Protected HTTP routes require `Authorization: Bearer <token>`.

<details>
<summary><strong>1. REST API Endpoints (Auth, Student, Jobs, Matching, Chat, Notifications, Health)</strong></summary>

#### Authentication (`/api/auth` — strict rate limit)
| Method | Endpoint | Access | Payload / Purpose |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | `{ email, password, role, adminSecret?, ...profile }` — atomic User + profile creation; constant-time defenses |
| `POST` | `/api/auth/login` | Public | `{ email, password }` — dummy bcrypt normalization + JWT issuance |
| `GET` | `/api/auth/google` | Public | Redirects to Google OAuth 2.0 consent screen |
| `GET` | `/api/auth/google/callback` | Public | Generates single-use Redis exchange code (60s TTL) & redirects to frontend |
| `POST` | `/api/auth/oauth/exchange` | Public | `{ code }` — atomic `MULTI GET + DEL` code swap for `{ token, user }` |
| `POST` | `/api/auth/setup-role` | Authenticated | `{ role: 'STUDENT' \| 'RECRUITER', ... }` — transactionally sets role + profile (rejects `ADMIN`) |

#### Candidate & Profile (`/api/student`)
| Method | Endpoint | Access | Payload / Purpose |
|---|---|---|---|
| `GET` | `/api/student/profile` | Student | Retrieves student profile, CGPA, skills, and verified `resumeUrl` |
| `PUT` | `/api/student/profile` | Student | Updates profile fields (`firstName`, `lastName`, `college`, `cgpa`, `experienceYears`) |
| `GET` | `/api/student/resume-signature` | Student | Issues Cloudinary upload signature + local HMAC-SHA256 `uploadToken` (15m TTL) |
| `POST` | `/api/student/resume` | Student | Accepts `{ publicId, uploadToken }` (or multipart PDF fallback); returns HTTP `202 { jobId, status }` |
| `GET` | `/api/student/resume-status/:jobId` | Student | Polls BullMQ job state scoped strictly to authenticated owner (`404` otherwise) |
| `GET` | `/api/student/recruiter-profile` | Recruiter | Retrieves recruiter `companyName` & `designation` |
| `PUT` | `/api/student/recruiter-profile` | Recruiter | Updates recruiter organization profile |

#### Jobs & Applications (`/api/jobs` & `/api/eligibility`)
| Method | Endpoint | Access | Payload / Purpose |
|---|---|---|---|
| `GET` | `/api/jobs` | Authenticated | Active jobs feed via gzip Redis Cache-Aside + prebuilt HTTP buffer (`TTL: 1h`) |
| `POST` | `/api/jobs` | Recruiter, Admin | Extracts `requiredSkills` via Gemini once, saves job, invalidates cache |
| `GET` | `/api/jobs/my-postings` | Recruiter, Admin | Postings authored by authenticated recruiter |
| `GET` | `/api/jobs/admin-stats` | Admin | Platform counts (total students, active jobs, applications) |
| `GET` | `/api/jobs/:jobId/applicants` | Recruiter, Admin | Job applicants sorted descending by `matchScore` |
| `PATCH` | `/api/jobs/applications/:id/status` | Recruiter, Admin | Transitions `PENDING` -> `SHORTLISTED` / `REJECTED`; creates chat channel on shortlist |
| `GET` | `/api/jobs/:id` | Authenticated | Single job details (`job:<id>` cached) |
| `PATCH` | `/api/jobs/:id` | Recruiter (owner), Admin | Updates job posting and atomically invalidates Redis job cache |
| `DELETE` | `/api/jobs/:id` | Recruiter (owner), Admin | Deletes job (cascades apps/chats) and invalidates cache |
| `GET` | `/api/eligibility/matches` | Student | Personalized top 20 active jobs scored & ranked in-memory |
| `POST` | `/api/eligibility/apply/:jobId` | Student | Validates `>= 50%` score, writes application (`409` on duplicate), alerts recruiter |

#### Chat, Notifications & Health (`/api/chat`, `/api/notifications`, `/api/health`)
| Method | Endpoint | Access | Payload / Purpose |
|---|---|---|---|
| `GET` | `/api/chat/conversations` | Authenticated | Lists active conversations with last message & unread badge counts |
| `GET` | `/api/chat/conversations/:conversationId` | Authenticated | Participant-verified conversation metadata |
| `GET` | `/api/chat/conversations/:conversationId/messages` | Authenticated | Chronological conversation history |
| `POST` | `/api/chat/conversations/:conversationId/messages` | Authenticated | `{ content, tempId / clientMsgId }` — atomic `$transaction` persistence + post-commit Socket emit |
| `GET` | `/api/notifications` | Authenticated | Latest 30 notifications & unread count |
| `PATCH` | `/api/notifications/mark-all-read` | Authenticated | Marks all notifications read |
| `PATCH` | `/api/notifications/:id/read` | Authenticated | Marks single notification read |
| `DELETE` | `/api/notifications/:id` | Authenticated | Deletes notification |
| `GET` | `/api/health` | Public | Health probe returning `{ status: 'ok', timestamp, message }` |

</details>

<details>
<summary><strong>2. Socket.IO Event Contract (Rooms, Presence, Messaging, Background Worker)</strong></summary>

| Event Name | Direction | Room / Scope | Payload / Description |
|---|---|---|---|
| `chat:join` | Client -> Server | `conversation:<id>` | `{ conversationId }` (ACK `{ ok }`); DB-checked for participant membership |
| `chat:leave` | Client -> Server | `conversation:<id>` | `{ conversationId }` — leaves room |
| `chat:typing` | Client -> Server | `conversation:<id>` | `{ conversationId, isTyping }` (requires active room membership) |
| `chat:peer_typing` | Server -> Client | `conversation:<id>` | `{ conversationId, userId, isTyping }` |
| `chat:mark_read` | Client -> Server | `conversation:<id>` | `{ conversationId }` — batch updates unread DB messages & broadcasts receipt |
| `chat:read_receipt` | Server -> Client | `conversation:<id>` | `{ conversationId, readBy, readAt }` |
| `chat:message` | Server -> Client | `conversation:<id>` | Persisted message + `tempId` for optimistic reconciliation |
| `chat:unread_increment` | Server -> Client | `user:<id>` | `{ conversationId }` |
| `presence:query` | Client -> Server | `presence:<targetId>` | `{ userIds }` — DB-verifies shared conversation per target (`403` on non-peers); joins presence rooms & returns online map |
| `presence:unsubscribe` | Client -> Server | `presence:<targetId>` | `{ userIds? }` — removes socket from presence rooms |
| `presence:update` | Server -> Client | `presence:<userId>` | `{ userId, isOnline }` emitted strictly on `0 -> 1` connect / `N -> 0` disconnect |
| `resume:parsed` | Server -> Client | `user:<userId>` | Extracted skills, CGPA, projects, experience, and verified `resumeUrl` |
| `resume:parse-failed` | Server -> Client | `user:<userId>` | `{ jobId, message }` on terminal / `UnrecoverableError` failure |
| `application:status_changed` | Server -> Client | `user:<userId>` | Live shortlist/reject notification + `conversationId` |
| `recruiter:new_applicant` | Server -> Client | `user:<recruiterId>` | Live applicant card update |
| `notification:new` | Server -> Client | `user:<userId>` | Real-time notification object |

</details>

---

## 📊 Verified Benchmarks & Testing

### Automated Offline Test Suites (`39/39` Passing in CI)
Zero external database, Redis, Cloudinary, or Gemini network calls required:
- **Backend (`cd backend && npm test` — `34` tests across `6` suites):**
  - `chatIdempotency.test.ts` — `tempId`/`clientMsgId` validation, `400`/`409` conflicts, 5x parallel dedup, `$transaction` rollback
  - `jobCache.test.ts` — `gzip` payload compression & `Accept-Encoding` negotiation (no double compression), 10-way singleflight coalescing, epoch Lua stale-fill prevention, DB outage fallback
  - `matcher.test.ts` — weight distribution, alias normalization, edge cases, prepared parity
  - `resumeUploadSecurity.test.ts` — canonical base64url HMAC verification, deterministic BullMQ `jobId`, worker SSRF/redirect/5 MB/%PDF- firewalls, Cloudinary `HTTP 401` signed download fallback
  - `socketPresence.test.ts` — JWT handshake auth, conversation participant `presence:query`, room-name manipulation rejection, unsubscribe/disconnect cleanup
  - `startupResilience.test.ts` — non-blocking `0.0.0.0:$PORT` boot under Redis/BullMQ timeouts, `PORT` parsing, graceful `503` when Google OAuth creds are absent in CI
- **Frontend (`cd frontend && npm test` — `5` tests):**
  - `chatMessageUtils.test.ts` — optimistic creation, HTTP/Socket deduplication in both orders, late HTTP timeout non-regression guard, cross-conversation draft isolation

### Reproducible Benchmark Summary ([backend/benchmarks/](file:///c:/Users/3GIN/Desktop/CareerNest/career-nest/backend/benchmarks/README.md))

| Area | Test Scope & Topology | Measured Result |
|---|---|---|
| **Auth, RBAC & Duplicate Prevention** (`auth-db-matcher.bench.ts`) | Real Express + Supabase Postgres + Upstash Redis; `25` simultaneous `POST /api/eligibility/apply/:jobId` + `5` simultaneous OAuth exchanges | Apply burst: **`1` HTTP `201`, `24` HTTP `409` (`1` DB row)** via `@@unique([studentId, jobId])`. OAuth burst: **`1` HTTP `200`, `4` HTTP `401`**. `3`-role RBAC (`STUDENT`, `RECRUITER`, `ADMIN`) verified. |
| **Job Feed & Caching** (`job-feed.bench.ts` + PG `EXPLAIN`) | `200` seeded jobs (`181` active returned), `500` applications; Autocannon `c=1` (`5 x 5s`) & `c=10` (`5 x 8s`) against localhost Express + remote Supabase/Upstash WAN TLS | PG `EXPLAIN`: `Index Scan`, **`0` Sort nodes**. Gzip shrunk payload **`93.8%`** (`95,162 B -> 5,902 B`). At **`c=1`**: `pool1` **`10.4` vs `1.2 req/s` (`8.67x`)**, p95 **`113.47 ms` vs `1,006.05 ms` (`-88.72%`)**, `0` fallbacks. At **`c=10`**: `pool1` sustained **`98.50 req/s` (`99 ms` p50, `125.11 ms` p95, `0` fallbacks)** vs uncached DB throttled at `4.0 req/s` (`7,326 ms` p95 WAN tail). |
| **Async Resume Ingestion** (`resume-enqueue.bench.ts`) | `n=15` sequential warm requests after warmup (`POST /api/student/resume` against real Express + Upstash BullMQ; Cloudinary/Gemini mocked in worker) | Enqueue HTTP `202`: **`191.30 ms` median (`212.52 ms` p95)** (vs `1,463.48 ms` synchronous validation). `5x` concurrent same-token -> `1` jobId. `0` Gemini calls on disguised/corrupt PDFs; `3`-attempt exponential retry verified. *(Excludes client-to-Cloudinary upload and async worker runtime.)* |
| **Socket.IO Real-Time Scale** (`socketio-2000.bench.ts`) | `2,000` concurrent WebSocket clients (`4` child Node processes x `500` clients) joined to one shared room on `127.0.0.1` loopback against 1 Node server | **`2,000/2,000` connected**, `0` failed, `0` disconnects, **`158.4 MB`** server RSS. `30` `chat:typing -> chat:peer_typing` broadcasts = **`60,000/60,000` deliveries (`100%`)** at **`33.63 ms` median (`56.01 ms` p95, `103.73 ms` p99)** room-broadcast latency. *(Loopback fan-out test with in-memory `authorizeConversation` hook.)* |
| **Matching Engine Throughput** (`auth-db-matcher.bench.ts`) | Production `calculateMatchScore` and `calculateMatchScoreFromPrepared` across `10,000` synthetic candidate-job pairs x `10` iterations after warmup | **`6.35 ms` median** (`8.55 ms` p95) for `calculateMatchScore`; **`2.40 ms` median** (`4.64 ms` p95) pre-prepared (`prepareStudentMatcher`), `0` per-match LLM calls. |

---

## 🗂️ Directory Structure

```text
career-nest/
├── .github/workflows/ci.yml       # GitHub Actions CI (backend tsc + 34 tests, frontend 5 tests + Vite build)
├── .gitignore / .gitattributes    # Repo hygiene & benchmark output exclusions
├── README.md
├── screenshots/                   # UI captures embedded above
├── backend/
│   ├── README.md                  # Backend folder map, beginner reading order & request traces
│   ├── prisma/
│   │   ├── schema.prisma          # 8 models, enums, composite indexes & unique constraints
│   │   └── migrations/            # 4 versioned SQL migrations
│   ├── src/
│   │   ├── config/                # prismaClient, redisClient (persistent TLS + optional pool), bullmq, socketServer, passport
│   │   ├── controllers/           # auth, student, job, eligibility, chat, notification
│   │   ├── middlewares/           # auth.middleware (JWT/RBAC), rateLimiter, upload.middleware
│   │   ├── routes/                # Express 5 route modules
│   │   ├── services/              # jobCache (gzip/singleflight), resumeUploadSecurity, matcher, llm, notification
│   │   ├── workers/               # resumeParser.worker.ts (BullMQ consumer)
│   │   ├── app.ts                 # Express pipeline & router mounting
│   │   ├── bootstrap.ts           # Non-blocking HTTP/Socket/Worker startup & graceful shutdown
│   │   └── server.ts              # Production process entrypoint
│   ├── tests/                     # 6 offline unit test suites (34 tests)
│   ├── benchmarks/                # 4 curated benchmark harnesses + results/ + README.md
│   ├── .env.example
│   ├── package.json
│   └── tsconfig.json
└── frontend/
    ├── README.md                  # Frontend folder map, beginner reading order & key UI patterns
    ├── src/
    │   ├── components/            # LiveChatDrawer, chatMessageUtils, NotificationBell, Layout, ProfilePanel, etc.
    │   ├── lib/                   # axios (Bearer interceptor), socket (reconnect client), cn
    │   ├── pages/                 # Landing, Auth, AuthSetup, OAuthCallback, student/recruiter/admin Dashboards
    │   ├── store/                 # Zustand authStore & chatStore
    │   ├── App.tsx                # Protected React Router routes
    │   └── main.tsx
    ├── tests/                     # Offline optimistic-chat unit tests (5 tests)
    ├── .env.example
    ├── package.json
    └── vite.config.ts
```

---

## 🛠️ Local Setup Guide

### Prerequisites
- **Node.js `20+`** (CI targets Node `24` for native `--experimental-strip-types` test execution) & **npm `9+`**
- **PostgreSQL `14+`** (local Postgres or hosted pooler like Supabase/Neon)
- **Redis `6+`** (local Redis or Upstash Redis)
- Optional for full AI/media/OAuth flows: **Google Gemini API Key**, **Cloudinary credentials**, **Google OAuth Client ID & Secret**

### 1. Clone & Configure Environment
```bash
git clone https://github.com/harshu06969o/Career-Nest.git
cd Career-Nest

cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
# Edit backend/.env with your PostgreSQL, Redis, JWT_SECRET, RESUME_UPLOAD_SECRET, etc.
```

### 2. Start Backend (`http://localhost:5000`)
```bash
cd backend
npm install
npx prisma generate
npx prisma migrate deploy   # Applies all 4 migrations cleanly

# Run offline tests & typecheck (no DB/Redis required)
npm run build
npm test

# Start dev server (Express API + Socket.IO gateway + BullMQ worker)
npm run dev
```

### 3. Start Frontend (`http://localhost:5173`)
```bash
cd frontend
npm install

# Run offline unit tests & build check
npm test
npm run build

# Start Vite dev server (proxies /api -> http://localhost:5000)
npm run dev
```

Verify API health:
```bash
curl http://localhost:5000/api/health
```

---

## 🔒 Security Posture & Architectural Limitations

### Implemented Controls
- **Constant-Time Auth Timing:** Invalid login emails execute a dummy `bcrypt.compare` so attackers cannot enumerate registered emails via response timing.
- **Upload Replay & SSRF Defense:** Dedicated `RESUME_UPLOAD_SECRET` HMAC signing (`crypto.timingSafeEqual`), deterministic BullMQ job deduplication, manual redirect rejection, strict `https://res.cloudinary.com/<cloudName>/raw/upload/...` origin pinning, 5 MB cumulative download caps, and `%PDF-` / `pdf-parse` inspection before Gemini.
- **Database Transaction & Constraint Safety:** `@@unique([studentId, jobId])` prevents concurrent duplicate applications (`409`); `@@unique([conversationId, senderId, clientMsgId])` + `$transaction` guarantees idempotent chat writes (`200` retry / `409` tampered content) with post-commit Socket emissions.
- **Hardening Middleware:** `helmet` HTTP security headers, `trust proxy`, origin-restricted CORS, split IP rate limiting (`AUTH_RATE_LIMIT_MAX=30`, `RATE_LIMIT_MAX=1000` per 15m window), and Zod/runtime input validation.

### Known Scaling & Scope Boundaries
- **Single-Node WebSocket State:** `socketServer.ts` tracks `userSockets` in local Node memory without `@socket.io/redis-adapter`. Horizontal multi-instance deployment requires plugging in Redis Pub/Sub + shared Redis presence sets.
- **Single-Instance Singleflight:** `inFlightDbRefill` coalesces cache-miss storms per Node process; across multiple processes, each node runs one query while the Redis Lua `jobs:epoch` guard prevents stale cross-process cache overwrites.
- **Benchmark Assumptions:** Job-feed and enqueue latencies include WAN TLS hops to hosted Supabase/Upstash from one server; worker security tests mock external Cloudinary/Gemini APIs to avoid paid calls; Socket.IO 2,000-client fan-out ran on localhost loopback.

---

## 📄 License

Distributed under the **ISC License** (matching package manifests).
