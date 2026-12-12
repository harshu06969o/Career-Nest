# CareerNest Frontend — Architecture & Learning Map

Welcome to the CareerNest frontend! Built with **React 19, TypeScript, Vite, Tailwind CSS 4, Zustand, Axios, and Socket.IO Client**. If you are learning frontend React architecture from scratch, follow the map below to see how screens, state, REST calls, and WebSockets fit together.

---

## 📂 Folder-by-Folder Map

| Folder / File | Single Responsibility | Read When Learning... |
|---|---|---|
| [`src/main.tsx`](./src/main.tsx) & [`src/index.css`](./src/index.css) | React root mount + global Tailwind CSS 4 theme tokens and custom animations | How a Vite + React + Tailwind app initializes |
| [`src/App.tsx`](./src/App.tsx) | Route table (`/`, `/auth`, `/student`, `/recruiter`, `/admin`) with role-based guards | Client-side routing (`react-router-dom`) and RBAC UI protection |
| [`src/store/`](./src/store) | Global client state with Zustand: [`authStore.ts`](./src/store/authStore.ts) (persisted JWT/user) & [`chatStore.ts`](./src/store/chatStore.ts) (global chat drawer trigger) | Lightweight global state management (`localStorage` sync) |
| [`src/lib/`](./src/lib) | Shared singletons & helpers: [`axios.ts`](./src/lib/axios.ts) (API client + token auto-attach), [`socket.ts`](./src/lib/socket.ts) (authenticated WebSocket singleton), [`cn.ts`](./src/lib/cn.ts) (Tailwind class merge) | REST interceptors, singleton WebSockets, class composition |
| [`src/components/`](./src/components) | Reusable shell & interactive widgets (`Layout`, `ProtectedRoute`, `LiveChatDrawer`, `chatMessageUtils`, `NotificationBell`, `ProfilePanel`, `ResumeAnalyzing`, `CircularProgress`) | Component composition, optimistic chat UI, Web Audio API |
| [`src/pages/`](./src/pages) | Top-level screens: public onboarding (`Landing`, `Auth`, `OAuthCallback`, `AuthSetup`) and role dashboards (`student/`, `recruiter/`, `admin/`) | Multi-view dashboards, forms (`FormData`), modals, SVG charts |
| [`tests/`](./tests) | Native Node offline test suite ([`chatMessageUtils.test.ts`](./tests/chatMessageUtils.test.ts)) for optimistic UI & race-condition state helpers | Unit-testing React state helpers without a browser |

---

## 🧭 Recommended Beginner Reading Order (`#1` → `#11`)

1. **[`src/main.tsx`](./src/main.tsx)** & **[`src/App.tsx`](./src/App.tsx)** — See how pages render and how `<ProtectedRoute>` redirects unauthenticated or wrong-role users.
2. **[`src/store/authStore.ts`](./src/store/authStore.ts)** & **[`src/components/ProtectedRoute.tsx`](./src/components/ProtectedRoute.tsx)** — Understand how JWT login state persists across refreshes via `localStorage`.
3. **[`src/lib/axios.ts`](./src/lib/axios.ts)** — Learn how **request interceptors** automatically inject `Authorization: Bearer <token>` and **response interceptors** auto-logout on HTTP `401`.
4. **[`src/lib/socket.ts`](./src/lib/socket.ts)** — Learn how one lazy WebSocket client attaches the JWT handshake and exposes `disconnectSocket()` on logout.
5. **[`src/pages/Landing.tsx`](./src/pages/Landing.tsx)** & **[`src/pages/Auth.tsx`](./src/pages/Auth.tsx)** — Email signup/login with browser password-autofill `FormData` support and Google OAuth redirect.
6. **[`src/pages/OAuthCallback.tsx`](./src/pages/OAuthCallback.tsx)** & **[`src/pages/AuthSetup.tsx`](./src/pages/AuthSetup.tsx)** — Exchanges the single-use OAuth code (`POST /api/auth/oauth/exchange`) and lets new OAuth users pick `STUDENT` vs `RECRUITER`.
7. **[`src/components/Layout.tsx`](./src/components/Layout.tsx)** — Persistent navbar + `<NotificationBell />` + `<ProfilePanel />` + global `<LiveChatDrawer />`.
8. **[`src/components/NotificationBell.tsx`](./src/components/NotificationBell.tsx)** — Synthesizes an audible Web Audio API chime (`D5` → `A5`) and listens for live `notification:new` events.
9. **[`src/components/chatMessageUtils.ts`](./src/components/chatMessageUtils.ts)** & **[`src/components/LiveChatDrawer.tsx`](./src/components/LiveChatDrawer.tsx)** — Pure optimistic-message state transitions (`sending` → `sent`/`failed`), HTTP vs Socket deduplication, retry safety, and cross-conversation draft isolation.
10. **[`src/pages/student/Dashboard.tsx`](./src/pages/student/Dashboard.tsx)** — Dual-channel async resume upload (direct Cloudinary + Socket.IO `resume:parsed` + polling fallback), skill-gap analysis, and job matching.
11. **[`src/pages/recruiter/Dashboard.tsx`](./src/pages/recruiter/Dashboard.tsx)** & **[`src/pages/admin/Dashboard.tsx`](./src/pages/admin/Dashboard.tsx)** — Job posting, ranked applicant evaluation, shortlisting-to-chat workflow, and platform-wide stats.

---

## 🧠 Key Frontend Engineering Patterns Demonstrated

- **Stateless Axios + Zustand Interop:** Axios (`src/lib/axios.ts`) reads the persisted `careernest-auth` token cleanly and logs users out on expired tokens without causing circular React hook imports.
- **Direct-to-CDN Upload + Dual-Channel Sync:** `student/Dashboard.tsx` asks the backend for a short-lived signature (`GET /api/student/resume-signature`), uploads the PDF binary straight to Cloudinary without blocking Node.js, submits the `uploadToken` for `HTTP 202`, and listens for `resume:parsed` on Socket.IO with a 3-second polling safety net.
- **Race-Safe Optimistic Chat (`chatMessageUtils.ts`):** New messages appear instantly using a client-generated `tempId` (`status: 'sending'`). Whichever arrives first—HTTP response or Socket.IO broadcast—reconciles `tempId` → real DB `id` cleanly, while a conversation reference prevents slow HTTP responses from mutating the wrong chat room.

---

## ⚙️ Common Commands

```bash
npm run dev    # Start Vite dev server at http://localhost:5173 (proxies /api -> :5000)
npm test       # Run offline TypeScript unit tests (node --experimental-strip-types)
npm run build  # Run tsc typecheck + Vite production bundle -> dist/
```
