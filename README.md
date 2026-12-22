# Edu-Champs API

Express 5 + TypeScript + MongoDB (Mongoose). Auth is JWT access tokens plus rotating refresh tokens, and every login is tracked per device.

## Run it

```bash
cp .env.example .env        # then edit JWT_ACCESS_SECRET
npm install
npm run seed                # admin user + the Edu-Champs 5.0 cohort, teams and Sprint 1 sessions
npm run dev                 # http://localhost:3500
```

`npm run seed` prints the cohort's direct-invite code (switched off by default; the seeded cohort is open for applications). It is safe to re-run; it won't duplicate anything. The admin login comes from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` in `.env`. Change that password after first login.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start with auto-reload |
| `npm run seed` | Create admin, cohort, teams, sessions (idempotent) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test:unit` | Fast tests, no database needed |
| `npm run test:api` | Endpoint tests, need MongoDB (see below) |
| `npm test` | Both |

### Running the API tests

The API tests need a real MongoDB. `npm run test:api` finds one automatically, in this order:

1. `TEST_MONGODB_URI`, if you set it
2. a MongoDB already running on `127.0.0.1:27017` (the one Compass connects to)
3. a temporary one from `mongodb-memory-server`. On Windows this needs the [Visual C++ Redistributable](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist). If you see exit code `3221225785`, install it or just start your local MongoDB.

Each test file creates its own throwaway database (`educhamps_test_xxxx`) and drops it afterwards. Your real data is never touched.

## Structure

```
server.ts                  connects to MongoDB, starts listening
src/
  app.ts                   builds the Express app (also used by tests)
  config/env.ts            validated environment variables
  middleware/              auth (JWT + live-session check), error handling
  models/                  User, Cohort, Enrollment, Team, ClassSession, Attendance,
                           AuthSession, LoginEvent
  modules/
    auth/                  signup, login, refresh, logout, devices, login history
    cohorts/               what a student sees (cohort page, member list)
    profiles/              public student profiles (shared-cohort only)
    admin/                 everything admins manage
  utils/                   tokens, client IP/device/location parsing, helpers
scripts/seed.ts
tests/{unit,api}/
docs/API.md                endpoint reference
```

## How the important parts work

**Cohorts are first-class.** A user is not tied to one cohort. `Enrollment` links a user to a cohort (and optionally a team), so one person can be in Edu-Champs 2.0, 4.0 and 5.0, and the profile shows that history.

**Invite codes.** Each cohort has one code. New people use it on signup; existing accounts use `POST /api/auth/join`. Admins can disable, expire or regenerate it at any time.

**Auth.**
- The access token is a short JWT (15 min) kept in memory by the client.
- The refresh token is an opaque random string in an httpOnly cookie, scoped to `/api/auth`. Only its SHA-256 hash is stored.
- Refresh tokens rotate on every use. The previous one is accepted for 30 seconds so two tabs refreshing together don't log each other out.
- Every authenticated request also checks that its `AuthSession` is still live. Revoking a session (logout, admin action, suspension, password change) therefore takes effect immediately, not when the 15-minute token expires.

**Admin preview.** `X-View-As: <userId>` lets an admin see the student pages as that student. It is read-only, limited to `/api/cohorts` and `/api/profiles`, and ignored for non-admins. See `docs/API.md`.

**Login tracking.** Each login creates an `AuthSession` (one per device) holding the IP, location, browser, OS and device type. A separate append-only `LoginEvent` log records signups, logins, **failed** attempts (including unknown emails), logouts, revocations, password changes and resets, and which admin did it. Location comes from the offline `geoip-lite` database, so no IP is sent to a third party. It is city/region/country accuracy at best, and VPNs will show the VPN's location. Private addresses (localhost, 192.168.x.x) show as "Local network".

**Behind a proxy.** Set `TRUST_PROXY=1` when deployed behind Render, Railway, Nginx and similar, otherwise every user's IP will be the proxy's. Do not set it when the server is exposed directly, because clients could then fake their IP with `X-Forwarded-For`.

**Production cookies.** If the client and API are on different sites (for example `educhamps.com` and `api.railway.app`), set `COOKIE_SAMESITE=none` (HTTPS required). Same-site setups (`app.educhamps.com` and `api.educhamps.com`) can stay on `lax`.

## Known limits

- No email yet. Anyone can sign up (code optional) and apply to open cohorts. Admins can also create users or share a direct invite code, and password resets return a one-time temporary password to the admin.
- Login rate limiting is per IP (30 attempts per 15 minutes on login and signup). There is no per-account lockout.
- Access tokens carry the role, but the server re-reads role and status from the database on every request, so role changes apply immediately.
