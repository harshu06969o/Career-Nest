# CareerNest frontend

React builds the screen from **components**, functions that return part of the page. A component receives inputs called **props**. It remembers changing values in **state**. A **hook** is a function such as `useState` or `useStudentData` that lets a component use React features.

## Find the screen you see

1. [main.tsx](src/main.tsx) puts React inside the `root` element in [index.html](index.html).
2. [App.tsx](src/App.tsx) matches the browser address to a page. `lazy` downloads a page when needed. `Suspense` displays a loading message while the download finishes.
3. [Layout.tsx](src/components/Layout.tsx) keeps the navigation, bell and chat mounted. `Outlet` marks the spot where the current page appears.
4. [ProtectedRoute.tsx](src/components/ProtectedRoute.tsx) reads the [saved session](src/store/authStore.ts) and redirects visitors who cannot view a page. The server checks permissions on protected requests too.
5. Open a dashboard and find `activeView`. Changing this value switches the visible panel while keeping the dashboard's state.

## Follow the Apply button

Start in [JobMatchList.tsx](src/pages/student/JobMatchList.tsx) and search for `onApply(job.id, job.title)`.

```tsx
onClick={() => void onApply(job.id, job.title)}
```

| Read this part | What it means |
| --- | --- |
| `onClick` | Ask React to run a function when the student clicks. |
| `() =>` | Give React a function to call later. This prevents an application from being sent as the page renders. |
| `onApply` | A function from [Dashboard.tsx](src/pages/student/Dashboard.tsx). Look in `jobListProps` to see how `handleApply` gets this name. |
| `job.id, job.title` | The ID selects the posting on the server. The title appears in the success message. |
| `void` | The click handler ignores the returned promise. `handleApply` waits for the response and catches errors inside its own function. |

Now open [useStudentData.ts](src/pages/student/useStudentData.ts) and search for `handleApply`.

1. `setApplying(jobId)` marks the clicked job as busy. The button checks that ID to prevent another click while waiting.
2. `await api.post(...)` sends the request. [axios.ts](src/lib/axios.ts) adds the API address and the signed-in user's token. Follow it into [the backend](../backend/README.md#follow-one-application).
3. On success, `setAppliedJobs` creates a new `Set` containing the job ID. A set keeps each ID once. React sees the new value and renders the button again.
4. `catch` shows an error if the request failed. `finally` clears the busy state on either outcome.

**Try a read-only exercise.** With a student account in a local development database, open the browser's Network tab and refresh Job Matches. Find `GET /api/eligibility/matches`, inspect `data[0].matchScore` if there is a result, and compare it with the first card. Look at `canApply` to explain why a button is enabled or disabled.

## Follow another feature

| Feature | Where to start |
| --- | --- |
| Sign-in | [Auth](src/pages/Auth.tsx) handles password forms. [OAuthCallback](src/pages/OAuthCallback.tsx) handles returning Google users and [AuthSetup](src/pages/AuthSetup.tsx) collects a new user's role. |
| Student | [Dashboard](src/pages/student/Dashboard.tsx) shares data between views. [Documents](src/pages/student/Documents.tsx) accepts PDFs. [resumeUpload.ts](src/pages/student/resumeUpload.ts) sends the file. [useStudentData](src/pages/student/useStudentData.ts) tracks the queue job through socket events and polling. |
| Scores | [ProfileAnalysis](src/pages/student/ProfileAnalysis.tsx) estimates overall profile strength. [The server matcher](../backend/src/services/matcher.service.ts) decides eligibility for a specific job. These numbers can differ. |
| Recruiter | [Dashboard](src/pages/recruiter/Dashboard.tsx) owns the draft shown in [PostJob](src/pages/recruiter/PostJob.tsx). [useRecruiterData](src/pages/recruiter/useRecruiterData.ts) updates both applicant lists and opens chat after shortlisting. |
| Admin | [Admin dashboard](src/pages/admin/Dashboard.tsx) requests active jobs and platform totals separately. |
| Notifications | [NotificationBell](src/components/NotificationBell.tsx) opens the dropdown. [useNotifications](src/components/notifications/useNotifications.ts) combines stored alerts with live events and plays the chime. |
| Chat | [chatStore](src/store/chatStore.ts) opens [LiveChatDrawer](src/components/LiveChatDrawer.tsx). [useConversations](src/components/chat/useConversations.ts) tracks the inbox and online users. [useChatMessages](src/components/chat/useChatMessages.ts) sends and receives messages. |

## Learn from an offline test

A chat bubble appears immediately, before the server confirms it. This is called an **optimistic update**. The HTTP reply and [socket event](src/lib/socket.ts) can arrive in either order. Both carry an ID that [chatMessageUtils.ts](src/components/chatMessageUtils.ts) can match to the original bubble.

Read [chatMessageUtils.test.ts](tests/chatMessageUtils.test.ts). If the socket confirms delivery and the HTTP request later times out, what should the bubble show? It stays **sent**. The test checks that the late error cannot undo the earlier confirmation.

## Commands

From `frontend/`, run `npm ci` once after cloning. Use Node.js 24 as in [CI](../.github/workflows/ci.yml).

| Command | Purpose |
| --- | --- |
| `npm run dev` | Serve the app at [localhost:5173](http://localhost:5173). Start the [backend](../README.md#-local-setup-guide) for live data. |
| `npm test` | Run the chat tests without a browser or running API. |
| `npm run build` | Check TypeScript and produce the deployable files in `dist/`. |
| `npm run preview` | Serve the production build locally. The development proxy applies to the dev server. |
