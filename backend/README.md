# CareerNest backend

The backend is the program that answers the browser. Express chooses the function to run, Prisma reads and writes PostgreSQL, and Socket.IO delivers live updates.

## First request

Open [server.ts](src/server.ts), then [bootstrap.ts](src/bootstrap.ts). The server starts listening before it waits for Redis. This lets a visitor reach [the health route in app.ts](src/app.ts) while background services are connecting.

With the server running, visit [localhost:5000/api/health](http://localhost:5000/api/health). Find `app.get('/api/health', ...)` and compare the fields inside `res.json(...)` with the response in your browser. The timestamp changes when you refresh. This endpoint checks that Express can answer. Database and queue availability are separate questions.

## Follow one application

Start with [the Apply button in React](../frontend/README.md#follow-the-apply-button). Suppose the job ID is `job42`. The browser sends `POST /api/eligibility/apply/job42`.

[app.ts](src/app.ts) sends requests starting with `/api/eligibility` to [eligibility.routes.ts](src/routes/eligibility.routes.ts). Read this line from left to right.

```ts
router.post('/apply/:jobId', verifyToken, studentOnly, checkAndApply);
```

| Part | What happens |
| --- | --- |
| `router.post` | Express looks for a POST request, which asks the server to perform an action. |
| `:jobId` | This part of the address can change. Express puts `job42` in `req.params.jobId`. |
| [`verifyToken`](src/middlewares/auth.middleware.ts) | Check the signed token from the request header. Set `req.user` to the verified identity and call `next()` to continue. An invalid token ends the request with `401`. |
| `studentOnly` | Check the role on `req.user`. A signed-in recruiter gets `403` here. |
| [`checkAndApply`](src/controllers/eligibility.controller.ts) | Load the student and current posting, check the resume and score, then try to save a pending application. |

The browser can show a listing that a recruiter has just closed. The controller reads the current job from PostgreSQL and returns `410` if it is closed. A successful insert returns `201`. If two clicks arrive together, [the unique student and job pair](prisma/schema.prisma) lets only one insert succeed. The controller translates Prisma's `P2002` into `409` for the duplicate.

**Try it offline.** Open [jobRoutes.test.ts](tests/jobRoutes.test.ts), find a request to `/apply/` and predict its response before reading the assertion. Run `npx tsx --test tests/jobRoutes.test.ts` from `backend/` after installing dependencies and generating Prisma Client.

## Work out a match by hand

Open [matcher.service.ts](src/services/matcher.service.ts). Suppose a job requires JavaScript and SQL, a CGPA of 7, and two years of experience. The student knows JS, has a CGPA of 8 and has one year of experience.

| Input | Calculation | Points |
| --- | --- | ---: |
| Skills | JS is an alias for JavaScript. One of two skills matches. | 35 |
| CGPA | 8 meets the minimum of 7. | 15 |
| Experience | One year covers half of the two requested years. | 7.5 |

The matcher rounds the sum once. **57.5 becomes 58**, above the 50-point cutoff. Changing the experience to zero gives exactly 50, which still qualifies. [Matcher tests](tests/matcher.test.ts) cover boundary cases. The student dashboard's separate profile analysis gives general advice.

## Where to read next

| Question | Files and decisions |
| --- | --- |
| How does sign-in work? | [Auth routes](src/routes/auth.routes.ts) choose password or Google sign-in. [Passport](src/config/passport.ts) identifies the Google user. [The auth controller](src/controllers/auth.controller.ts) exchanges a one-use code for a session. Redis holds the code for up to 60 seconds. A fallback code lives only in the process that issued it. |
| Where do listings come from? | [The job controller](src/controllers/job.controller.ts) asks [the cache service](src/services/jobCache.service.ts) for active jobs. Concurrent misses can share a database query. A version number prevents a slow query from caching an outdated listing after an edit. |
| Why does a PDF upload return `202`? | [The student controller](src/controllers/student.controller.ts) checks [the signed upload](src/services/resumeUploadSecurity.service.ts) and adds work to [the queue](src/config/bullmq.ts). The [worker](src/workers/resumeParser.worker.ts) checks the file before [Gemini extraction](src/services/llm.service.ts). `202` means accepted for processing. |
| Who may review applications? | [The application controller](src/controllers/application.controller.ts) checks ownership or admin access. Shortlisting creates a conversation or reuses the existing one. |
| Why does a retry show one chat bubble? | [The chat controller](src/controllers/chat.controller.ts) uses a client message ID to recognize retries. It commits the database changes before publishing a message. [Socket.IO](src/config/socketServer.ts) checks who can join a conversation. |
| How do alerts work? | [The notification controller](src/controllers/notification.controller.ts) handles the signed-in user's inbox. [The email service](src/services/notification.service.ts) skips confirmation email when SMTP credentials are missing. |

## Commands

Follow [local setup](../README.md#-local-setup-guide) first. Run these commands in `backend/`.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the API and restart when source files change. |
| `npm run build` | Type-check the application and compile `src/` into `dist/`. |
| `npm start` | Run the compiled server after a build. |
| `npm test` | Run the offline test suites. |
| `npx tsc --noEmit -p tsconfig.benchmarks.json` | [Check all benchmark files](benchmarks/README.md) against the application types without running a load test. |
