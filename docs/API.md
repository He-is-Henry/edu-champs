# API reference

Base URL: `http://localhost:3500/api`. JSON in, JSON out.
Authenticated routes need `Authorization: Bearer <accessToken>`. Browsers must send requests with `withCredentials: true` so the refresh cookie is included.

**Errors** always look like:

```json
{ "error": { "message": "Human readable", "code": "MACHINE_CODE", "issues": [{ "path": "email", "message": "..." }] } }
```

`issues` appears only on `400 VALIDATION_ERROR`. Codes the client cares about: `TOKEN_EXPIRED` (refresh and retry), `SESSION_REVOKED` (log out), `INVALID_INVITE`, `EMAIL_TAKEN`, `ACCOUNT_SUSPENDED`, `INVALID_CREDENTIALS`.

## Auth: `/api/auth`

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| POST | `/signup` | no | Open to everyone. `{ name, email, password (8–72), country, timezone?, inviteCode? }`. No code = an account with no cohort. A valid code also joins that cohort and issues a student ID; a wrong code is an error → `201 { user, accessToken, expiresIn }` + refresh cookie |
| POST | `/login` | no | `{ email, password }` → `{ user, accessToken, expiresIn }` + refresh cookie |
| POST | `/refresh` | cookie | Rotates the cookie, returns `{ user, accessToken, expiresIn }` |
| POST | `/logout` | cookie | Revokes this session and clears the cookie |
| GET | `/me` | yes | `{ user, enrollments[] }` (each with `cohort` and `team`) |
| POST | `/join` | yes | `{ inviteCode }`: join another cohort. `403 REMOVED_FROM_COHORT` if an admin removed you from it |
| PATCH | `/me` | yes | `{ timezone? (IANA, validated), country? }` → `{ user }` |
| POST | `/change-email` | yes | `{ currentPassword, newEmail }`. Needs the current password (`400 INVALID_CREDENTIALS`), `400 SAME_EMAIL`, `409 EMAIL_TAKEN`. Signs out all *other* devices, keeps the old address in `previousEmail`, logs `email_changed` → `{ user, otherSessionsRevoked }` |
| POST | `/change-password` | yes | `{ currentPassword, newPassword }`. Signs out all *other* devices |
| GET | `/sessions` | yes | My active devices. Each has `ip`, `device`, `location`, `lastUsedAt`, `current` |
| DELETE | `/sessions/:id` | yes | Sign out one of my devices |
| POST | `/sessions/revoke-others` | yes | Sign out all devices except this one |
| GET | `/login-history` | yes | My last 50 events, failed attempts included |

## Public and applying: `/api/public`

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/cohorts` | no | Cohorts that are open for applications (switched on, not completed, deadline not passed). No invite codes |
| GET | `/cohorts/:slug` | no | One open cohort, else `404 COHORT_CLOSED` |
| POST | `/cohorts/:slug/apply` | **yes** | `{ level: beginner\|intermediate\|advanced, github?, motivation (20–1500) }`. Name, email and country come from the account. `409 ALREADY_APPLIED` (pending exists), `409 ALREADY_ENROLLED`, `403 REMOVED_FROM_COHORT`. Rate limited to 10 per hour per IP |
| GET | `/my-applications` | yes | The caller's own applications and their status |

## Cohorts: `/api/cohorts` (student view)

| Method | Path | Notes |
|---|---|---|
| GET | `/mine` | My enrollments with cohort and team, newest first |
| GET | `/:id/members` | Members and admins only. Everyone in the cohort: `{ id, name, country, team, status, joinedAt, isMe }`. No emails. Withdrawn and suspended people are left out |
| GET | `/:id` | Members and admins only. Returns `{ cohort, enrollment, team, teammates, sessions[], attendance }`. Each session has `myAttendance`. The invite code is never included |
| POST | `/:id/sessions/:sid/join` | Active members: opens the meeting link only from 10 min before the start to 20 min after (`403 JOIN_CLOSED` otherwise, `404 NO_MEET_LINK`). Marks attendance `present` with `source: auto` and `joinedAt` (never overwrites an existing mark) → `{ url }`. Admins get the link any time with no mark. Students never receive `meetUrl` in the cohort payload; sessions carry `hasMeetLink`, `joinOpensAt`, `joinClosesAt`, `joinOpen` |

## Quizzes: `/api/quizzes` (students)

| Method | Path | Notes |
|---|---|---|
| GET | `/?cohort=ID` | Published quizzes in my cohort with my progress (`availability`, `attemptsUsed`, `best`, `inProgress`) |
| POST | `/:qid/start` | Starts or resumes an attempt → questions **without answers**, `deadline`, saved `answers`. `403 QUIZ_NOT_OPEN`, `QUIZ_CLOSED`, `NO_ATTEMPTS_LEFT` |
| PUT | `/attempts/:aid/answers` | Autosave `{ answers: { questionId: optionIndex } }` |
| POST | `/attempts/:aid/submit` | Graded on the server; idempotent. Flags `timedOut` after limit + 60 s grace |
| GET | `/attempts/:aid` | Result. `review` (correct answers) appears per the quiz's `showAnswers`: `after_submit`, `after_close`, `never` |

## Projects, grades, certificates (students): `/api/cohorts`

| Method | Path | Notes |
|---|---|---|
| GET | `/:id/tasks` | Published tasks: `{ items[] }` with `kind` (`project`/`assignment`), `isFinal`, `mode` (`team`/`individual`), `dueAt`, `submitted`, `reviewStatus` |
| GET | `/:id/tasks/:tid/submission` | `{ submission, owner, teamName, dueAt, canEdit, lockedReason }`. Team tasks belong to the team (or me, with no team); individual tasks and all assignments belong to me |
| PUT | `/:id/tasks/:tid/submission` | Project: `{ title (3+), summary (10–1000), repoUrl, liveUrl?, videoUrl?, slidesUrl? }`. Assignment: an `answer` or a `link`. `403 SUBMISSION_LOCKED` after the deadline or once approved. Editing after "changes requested" returns it to pending |
| GET | `/:id/grades` | `{ released: false }` until an admin releases; then `{ released, max, scores (incl. quizzes), total, complete, comment }` |
| GET | `/:id/certificate` | `{ certificate }` (null if none, or revoked) |

## Public (no login): `/api/public`

| Method | Path | Notes |
|---|---|---|
| GET | `/certificates/:code` | Case-insensitive. `{ valid: true, name, studentId, cohortName, issuedAt }`. Revoked → `{ valid: false, code, cohortName }` with no name. Unknown → `404 CERTIFICATE_NOT_FOUND` |
| GET | `/showcase?cohort=slug` | Approved **and** featured projects: title, summary, links, team name, member names, cohort. No emails |

## Profiles: `/api/profiles`

| Method | Path | Notes |
|---|---|---|
| GET | `/:userId` | A person's public profile: `{ id, name, country, memberSince, cohorts[{ id, name, status, joinedAt, team }] }`. Allowed for yourself, admins, and anyone who shares a cohort with them (otherwise `403`). Never includes email, role, status or login data |

## Admin preview ("view as student")

An admin can send `X-View-As: <userId>` to see exactly what that student sees. The server then treats the request as that student, with student permissions.
It only works for **GET** requests to `/api/cohorts/*` and `/api/profiles/*`. Anything else with the header returns `403 VIEW_AS_READ_ONLY`, so a preview can never change data or reach admin or account endpoints. The header is ignored for non-admins. Responses from `/cohorts/mine` and `/cohorts/:id` include `viewingAs: { id, name }` (otherwise `null`).

## Admin: `/api/admin` (role `admin` only)

### Overview
| Method | Path | Notes |
|---|---|---|
| GET | `/stats` | `{ users, students, cohorts, activeSessions, byCountry[], recentEvents[] }` |

### Cohorts
| Method | Path | Body / notes |
|---|---|---|
| GET | `/cohorts` | All cohorts with `members` (active only) and `pendingApplications` counts |
| POST | `/cohorts` | `{ name, slug?, description?, status?, startDate?, endDate?, sprints?[] }`. Generates a direct-invite code, **switched off**. Applications start **closed** |
| GET | `/cohorts/:id` | `{ cohort (with invite), teams, sessions, members }` |
| PATCH | `/cohorts/:id` | Same fields as create (slug can't change) |
| PUT | `/cohorts/:id/invite` | `{ enabled?, regenerate?, expiresAt? (null clears) }` → the invite |
| GET | `/cohorts/:id/members` | Enrollments with user and team |
| PATCH | `/cohorts/:id/members/:userId` | `{ team?: id \| null, status?: active\|completed\|withdrawn }`. `400 MEMBER_REMOVED` for removed members |
| POST | `/cohorts/:id/members/:userId/remove` | `{ reason (3–500) }` required. Status becomes `removed`, team cleared. Account and other cohorts untouched. They disappear from the cohort for students and cannot rejoin with a code |
| POST | `/cohorts/:id/members/:userId/restore` | Back to `active` |

### Applications
| Method | Path | Notes |
|---|---|---|
| PUT | `/cohorts/:id/applications-settings` | `{ open?, closesAt? (null clears) }` |
| GET | `/cohorts/:id/applications` | `?status=` → `{ items, counts }` (`pending`, `enrolled`, `rejected`) |
| POST | `/applications/:aid/accept` | Enrols the applicant and issues a student ID → `{ application, studentId }`. Fails for removed members and suspended accounts. Allowed from `pending` or `rejected` |
| POST | `/applications/:aid/reject` | `{ reason? }`. Not allowed once enrolled |

An application always belongs to an account. A rejected person can apply again. Needs MongoDB 6.0+ (partial unique index on cohort and user for pending applications).

### Student IDs
Issued the moment someone joins a cohort by any route (accepted application, direct invite code at signup or via `/auth/join`, or created by an admin with a cohort). Format `PREFIX-0001`, where the prefix comes from the cohort slug (`edu-champs-5-c2ny` → `EC5C`) and the number counts up per cohort. Kept for life, including through remove and restore. Returned as `studentId` on every enrollment. Run `npm run backfill:ids` once to number enrollments that existed before this feature.

### Teams
| Method | Path | Body |
|---|---|---|
| POST | `/cohorts/:id/teams` | `{ name, project? }` |
| PATCH | `/teams/:teamId` | `{ name?, project? }` |
| DELETE | `/teams/:teamId` | Members become unassigned |

### Class sessions and attendance
| Method | Path | Body / notes |
|---|---|---|
| POST | `/cohorts/:id/sessions` | `{ title, kind: live\|team, startsAt, endsAt, sprint?, meetUrl?, recordingUrl?, notes? }` |
| PATCH | `/class-sessions/:sid` | Any of the above (e.g. add `recordingUrl` afterwards) |
| DELETE | `/class-sessions/:sid` | Also deletes its attendance |
| GET | `/class-sessions/:sid/attendance` | `{ session, items: [{ user, status \| null }] }` |
| PUT | `/class-sessions/:sid/attendance` | `{ records: [{ userId, status: present\|late\|absent\|excused }] }`. Upserts, members only. Sets `source: manual`, overriding an auto mark. The roster returns `{ user, status, source, joinedAt }` |

### Quizzes (admin)
| Method | Path | Notes |
|---|---|---|
| POST | `/quizzes/parse` | `{ json }` → the clean quiz, or `400` with issue paths. Accepts code fences and a bare array. Saves nothing |
| GET / POST | `/cohorts/:id/quizzes` | List with counts / create `{ title, description?, questions[{ question, options (2–6), answer: "A".."F", explanation? }], published?, timeLimitMinutes?, opensAt?, closesAt?, attemptsAllowed?, showAnswers? }` |
| GET / PATCH / DELETE | `/quizzes/:qid` | Questions lock once anyone has attempted (`409 QUIZ_HAS_ATTEMPTS`, also blocks delete). Settings accept `null` to clear. Publishing needs questions |
| GET | `/quizzes/:qid/results` | `{ quiz, summary { students, taken, averageScore }, items[] }` per active member |

### Projects, grades and certificates (admin)
| Method | Path | Notes |
|---|---|---|
| PUT | `/cohorts/:id/project-settings` | `{ gradesReleased? }` |
| GET / POST | `/cohorts/:id/tasks` | List / create `{ title, description?, kind: project\|assignment, isFinal? (projects only), mode: team\|individual (assignments are always individual), dueAt?, published? }`. A cohort can have any number of tasks, including several final projects. First publish notifies members |
| GET / PATCH / DELETE | `/tasks/:tid` | `409 TASK_HAS_SUBMISSIONS` blocks delete |
| GET | `/tasks/:tid/submissions` | `{ task, items[], missing[] }` |
| PATCH | `/submissions/:sid` | `{ reviewStatus?: pending\|approved\|changes_requested, feedback?, featured? }`. `409 NOT_APPROVED` when featuring unapproved work, `409 NOT_A_PROJECT` for assignments; un-approving un-features |
| GET | `/cohorts/:id/grades` | `{ max, gradesReleased, items[] }` per active member: `scores` (research, collaboration, functionality, ui, presentation), `quizzes` (computed), `total`, `complete`, `comment`, `certificate` |
| PUT | `/cohorts/:id/grades` | `{ records: [{ userId, scores?, comment? }] }`. Each score 0..its max; `null` clears one part, a missing part is untouched. `400 NOT_A_MEMBER` |
| PUT | `/cohorts/:id/teams/:teamId/grades` | `{ scores }` applied to every active team member |
| GET / POST | `/cohorts/:id/certificates` | List / issue `{ userIds? , minTotal? (default 50) }` → `{ issued, skipped }`. Holders of a valid one are skipped; a revoked one is reinstated with a fresh name copy |
| POST | `/certificates/:cid/revoke` | `{ reason }` |

Marks: research 10, quizzes 10, collaboration 15, functionality 30, UI 15, presentation 20 = 100. The quiz mark is the average of a student's best percentage over the cohort's published quizzes (untaken = 0) × 10.

### Users and login tracking
| Method | Path | Notes |
|---|---|---|
| GET | `/users` | Query: `q`, `role`, `status`, `country`, `cohort`, `page`, `limit` → `{ items, total, page, limit }` |
| POST | `/users` | `{ name, email, country?, role?, cohortId? }` → `{ user, tempPassword }`. Shown once; user must change it |
| GET | `/users/:id` | `{ user, enrollments, sessions[] (with active flag), events[] (last 100) }` |
| PATCH | `/users/:id` | `{ name?, country?, role?, status?, reason? }`. **Suspending requires `reason` (3–500)**; it is stored with who and when, shown to the user at login, and revokes all sessions. Reactivating clears it. Admins can't demote or suspend themselves |
| POST | `/users/:id/revoke-sessions` | Sign the user out everywhere |
| DELETE | `/users/:id/sessions/:sid` | Sign out one device |
| POST | `/users/:id/reset-password` | → `{ tempPassword }`. Revokes all sessions, forces a change on next login |

## Notifications, agenda, blog, jobs

**Notifications: `/api/notifications` (login)**

| Method | Path | Notes |
|---|---|---|
| GET | `/` | `?limit=` → `{ items[], unread }` (kept 90 days) |
| POST | `/read` | `{ ids? }`, none = all |
| GET | `/config` | `{ pushSupported, publicKey }` (push is off until VAPID keys are set) |
| POST | `/push/subscribe` | The browser's subscription JSON. One per device, attached to the login that made it: pushes stop when that login ends (logout, device limit, password change, admin sign-out). Re-subscribing on a shared device moves it to the current user |
| POST | `/push/unsubscribe` | `{ endpoint }` |
| GET / PUT | `/prefs` | Per-category switches: `sessions`, `quizzes`, `tasks`, `projects`, `grades`, `certificates`, `applications`, `announcements`, `quizClosing`, `schedule`, `newApplications` (admins only) |
| POST | `/test` | Sends yourself a test (ignores prefs) |

Admin: `POST /api/admin/cohorts/:id/announce` `{ title, body }` → `{ sent, members }`. It lands in every active member's inbox and as a push.

Automatic: session reminders 15 min before start; task reminders and quiz-closing reminders 24 h before the deadline (only to people who haven't handed in / taken it). Changing a session time, task deadline or quiz closing time re-arms its reminder. Admins get `newApplications` when someone applies; members get `schedule` when a session is added or moved. They run in-process every minute. On a host that sleeps (Render free), set `CRON_SECRET` and ping `POST /api/jobs/reminders` with header `x-cron-secret` every 5 minutes. 

**Agenda: `GET /api/agenda`** (login): `{ items[], undated[] }` for the next 60 days across my cohorts: sessions, quizzes, projects, final projects, assignments. Each has `type`, `title`, `at`, `label`, `done`, `cohort`, `url`. Drafts and past deadlines are left out.

**Blog**
- Public: `GET /api/public/cohorts/:slug/posts`, `GET /api/public/cohorts/:slug/posts/:postSlug` (published only).
- Admin: `GET / POST /api/admin/cohorts/:id/posts`, `GET / PATCH / DELETE /api/admin/posts/:pid`. Body is markdown. The slug is fixed once published.

**Health: `GET /api/health`** (no login): `{ ok, db, reminders: { running, lastRunAt, lastError } }`. Answers **503** when the database is disconnected or the reminder loop hasn't ticked for 3 minutes. Point an uptime monitor (UptimeRobot, every 5 min, email alerts) here: it keeps a sleeping host awake and tells you if reminders stop.

**Security log: `GET /api/admin/login-events`** (admin): `?limit=` (1–100, default 50), `?type=` (any login event type), `?before=` (the previous page's `nextBefore`). Returns `{ items[], nextBefore }`, `nextBefore` null at the end.

## Limits and retention
- Devices: `MAX_SESSIONS_PER_USER` (default 5). A new login beyond that signs out the least recently used device (`session_revoked`, reason `session_limit`).
- Login history: deleted automatically after `LOGIN_EVENT_RETENTION_DAYS` (default 180) by a TTL index. Expired or revoked device sessions are cleaned 30 days later. Changing the retention later needs a `collMod` on the index.
- IP and location: the right `TRUST_PROXY` number depends on how many proxies your host puts in front of the API (Render has several, so 1 can still show an internal `10.x` address). Open `GET /api/ip-check` from your phone on the deployed API: it shows `usedIp`, Express's view of the chain (`expressIps`) and the forwarding headers. Pick the `TRUST_PROXY` count that makes `usedIp` your real address, or set `CLIENT_IP_HEADER` to the header that carries it (e.g. `cf-connecting-ip`). With 0 every login shows a private address; a warning is logged in production. Old log entries keep the address they were recorded with.

## New env vars and scripts
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`npm run vapid` prints keys), `CRON_SECRET`, `MAX_SESSIONS_PER_USER`, `LOGIN_EVENT_RETENTION_DAYS`.
`npm run migrate:tasks`: turns old single-project submissions into a published "Final project" task per cohort. **Run it on the live database before starting the new server.**

## Login event types

`signup`, `login`, `login_failed` (reason: `bad_password`, `unknown_email`, `account_suspended`), `logout`, `session_revoked`, `password_changed`, `password_reset`, `account_suspended`, `email_changed` (reason `old -> new`), `session_revoked` also with reason `session_limit`. Each event stores `ip`, `userAgent`, `device { browser, os, type }`, `location { country, region, city, label }`, and `actor` when an admin caused it.
