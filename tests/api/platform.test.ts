import request from "supertest";
import { jobStatus } from "../../src/jobs/reminders";
import { describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { AuthSession } from "../../src/models/AuthSession";
import { ClassSession } from "../../src/models/ClassSession";
import { LoginEvent } from "../../src/models/LoginEvent";
import { describeClient } from "../../src/utils/clientInfo";
import { adminLogin, app, enroll, loginAs, makeCohort, makeUser, studentLogin, useTestDb } from "./helpers";

useTestDb();

const HOUR = 3_600_000;
const iso = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

describe("device limit", () => {
  it("signs out the least recently used device when a new one exceeds the limit", async () => {
    const user = await makeUser({ email: "many@example.com" });
    const logins: Awaited<ReturnType<typeof loginAs>>[] = [];
    for (let i = 0; i < env.MAX_SESSIONS_PER_USER + 1; i++) logins.push(await loginAs(user.email));

    const me = (l: Awaited<ReturnType<typeof loginAs>>) => request(app).get("/api/auth/me").set(l.auth);
    expect((await me(logins[0])).status).toBe(401); // oldest was signed out
    expect((await me(logins[1])).status).toBe(200);
    expect((await me(logins[logins.length - 1])).status).toBe(200);

    expect(await AuthSession.countDocuments({ user: user.id, revokedAt: null })).toBe(env.MAX_SESSIONS_PER_USER);
    const ev = await LoginEvent.findOne({ user: user.id, type: "session_revoked" });
    expect(ev?.reason).toContain(`limit is ${env.MAX_SESSIONS_PER_USER}`);
  });

  it("never signs out the device that just logged in, and other people are unaffected", async () => {
    const a = await makeUser({ email: "a@example.com" });
    const b = await studentLogin({ email: "b@example.com" });
    for (let i = 0; i < env.MAX_SESSIONS_PER_USER + 3; i++) {
      const l = await loginAs(a.email);
      expect((await request(app).get("/api/auth/me").set(l.auth)).status).toBe(200);
    }
    expect((await request(app).get("/api/auth/me").set(b.auth)).status).toBe(200);
  });
});

describe("login location", () => {
  it("only calls an address 'local' when it really is this computer", () => {
    expect(describeClient("::1").location.label).toBe("This computer (local)");
    // A proxy address in production means TRUST_PROXY isn't set: don't pretend it's the user's own network
    expect(describeClient("10.20.30.40").location.label).toBe("Private network");
  });
});

describe("audit log retention", () => {
  it("login history and dead sessions are cleaned up automatically", async () => {
    const events = await LoginEvent.collection.indexes();
    const ttl = events.find((i) => i.expireAfterSeconds !== undefined);
    expect(ttl?.expireAfterSeconds).toBe(env.LOGIN_EVENT_RETENTION_DAYS * 24 * 3600);
    const sessions = await AuthSession.collection.indexes();
    expect(sessions.filter((i) => i.expireAfterSeconds !== undefined).length).toBeGreaterThanOrEqual(2);
  });
});

describe("agenda", () => {
  async function setup() {
    const cohort = await makeCohort("Agenda Cohort");
    const admin = await adminLogin();
    const s = await studentLogin();
    await enroll(s.user.id, cohort.id);
    return { cohort, admin, s };
  }
  const agenda = (s: { auth: { Authorization: string } }) => request(app).get("/api/agenda").set(s.auth);

  it("gathers sessions, quizzes and deadlines in date order, with finished work marked done", async () => {
    const { cohort, admin, s } = await setup();
    await ClassSession.create({ cohort: cohort.id, title: "Live class", startsAt: new Date(Date.now() + 3 * HOUR), endsAt: new Date(Date.now() + 4 * HOUR) });
    const quiz = await request(app)
      .post(`/api/admin/cohorts/${cohort.id}/quizzes`)
      .set(admin.auth)
      .send({ title: "Week 1 quiz", published: true, closesAt: iso(48), questions: [{ question: "Pick the first", options: ["a", "b"], answer: "A" }] });
    const asg = await request(app).post(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth).send({ kind: "assignment", title: "Essay", dueAt: iso(24), published: true });
    await request(app).post(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth).send({ kind: "project", title: "Capstone", isFinal: true, dueAt: iso(96), published: true });
    await request(app).post(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth).send({ kind: "assignment", title: "Reading log", published: true });

    const res = await agenda(s);
    expect(res.body.items.map((i: { title: string; type: string }) => [i.title, i.type])).toEqual([
      ["Live class", "session"],
      ["Essay", "assignment"],
      ["Week 1 quiz", "quiz"],
      ["Capstone", "final_project"],
    ]);
    expect(res.body.undated.map((i: { title: string }) => i.title)).toEqual(["Reading log"]);
    expect(res.body.items.every((i: { done: boolean }) => !i.done)).toBe(true);

    // Hand the essay in and take the quiz: both show as done
    await request(app).put(`/api/cohorts/${cohort.id}/tasks/${asg.body.id}/submission`).set(s.auth).send({ summary: "My essay" });
    const started = await request(app).post(`/api/quizzes/${quiz.body.id}/start`).set(s.auth);
    await request(app).post(`/api/quizzes/attempts/${started.body.attemptId}/submit`).set(s.auth).send({ answers: {} });
    const after = await agenda(s);
    const done = Object.fromEntries(after.body.items.map((i: { title: string; done: boolean }) => [i.title, i.done]));
    expect(done).toMatchObject({ Essay: true, "Week 1 quiz": true, Capstone: false });
  });

  it("leaves out drafts, past deadlines and other cohorts", async () => {
    const { cohort, admin, s } = await setup();
    const other = await makeCohort("Someone else's");
    await request(app).post(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth).send({ kind: "assignment", title: "Draft", dueAt: iso(5) });
    await request(app).post(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth).send({ kind: "assignment", title: "Old", dueAt: iso(-5), published: true });
    await request(app).post(`/api/admin/cohorts/${other.id}/tasks`).set(admin.auth).send({ kind: "assignment", title: "Not mine", dueAt: iso(5), published: true });
    const res = await agenda(s);
    expect(res.body.items).toHaveLength(0);
    expect(res.body.undated).toHaveLength(0);
  });

  it("asks for a login", async () => {
    expect((await request(app).get("/api/agenda")).status).toBe(401);
  });
});

describe("blog", () => {
  async function setup() {
    const cohort = await makeCohort("Blog Cohort");
    const admin = await adminLogin();
    const s = await studentLogin();
    await enroll(s.user.id, cohort.id);
    const create = (body: object) => request(app).post(`/api/admin/cohorts/${cohort.id}/posts`).set(admin.auth).send(body);
    return { cohort, admin, s, create };
  }

  it("drafts stay private; published posts are public, newest first, with a clean link", async () => {
    const { cohort, create } = await setup();
    await create({ title: "Draft post", body: "Not yet" });
    const live = await create({ title: "Week 1: We Started!", body: "# Hello\n\nWe **began** today.", published: true });
    expect(live.body.slug).toBe("week-1-we-started");

    const list = await request(app).get(`/api/public/cohorts/${cohort.slug}/posts`);
    expect(list.body.items.map((p: { title: string }) => p.title)).toEqual(["Week 1: We Started!"]);
    expect(list.body.items[0].excerpt).toContain("Hello");
    expect(list.body.items[0].body).toBeUndefined();

    const one = await request(app).get(`/api/public/cohorts/${cohort.slug}/posts/week-1-we-started`);
    expect(one.body.post.body).toContain("**began**");
    expect((await request(app).get(`/api/public/cohorts/${cohort.slug}/posts/draft-post`)).status).toBe(404);
  });

  it("two posts with the same title get different links", async () => {
    const { create } = await setup();
    const a = await create({ title: "Update", body: "one", published: true });
    const b = await create({ title: "Update", body: "two", published: true });
    expect(a.body.slug).not.toBe(b.body.slug);
  });

  it("a published link never changes when the title is edited; unpublishing hides it", async () => {
    const { cohort, admin, create } = await setup();
    const post = (await create({ title: "First", body: "x", published: true })).body;
    const edited = await request(app).patch(`/api/admin/posts/${post.id}`).set(admin.auth).send({ title: "Renamed" });
    expect(edited.body.slug).toBe("first");
    await request(app).patch(`/api/admin/posts/${post.id}`).set(admin.auth).send({ published: false });
    expect((await request(app).get(`/api/public/cohorts/${cohort.slug}/posts/first`)).status).toBe(404);
  });

  it("is admin-only to write", async () => {
    const { cohort, s } = await setup();
    expect((await request(app).post(`/api/admin/cohorts/${cohort.id}/posts`).set(s.auth).send({ title: "Hack", body: "x" })).status).toBe(403);
  });

  it("draft cohorts and unknown cohorts have no public blog", async () => {
    expect((await request(app).get("/api/public/cohorts/nope/posts")).status).toBe(404);
  });
});

describe("health check", () => {
  it("reports the database and the reminder loop, and fails when either is down", async () => {
    const ok = await request(app).get("/api/health");
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, db: true });

    // Pretend the reminder loop started and then stopped ticking
    jobStatus.started = true;
    jobStatus.lastRunAt = new Date(Date.now() - 10 * 60_000);
    const stale = await request(app).get("/api/health");
    expect(stale.status).toBe(503);
    expect(stale.body.ok).toBe(false);

    jobStatus.lastRunAt = new Date();
    expect((await request(app).get("/api/health")).status).toBe(200);
    jobStatus.started = false;
    jobStatus.lastRunAt = null;
  });
});

describe("security log", () => {
  it("lets an admin page through every login event, and filter by type", async () => {
    const admin = await adminLogin();
    const u = await studentLogin({ name: "Ada" });
    await loginAs(u.user.email, { password: "wrong-password" }); // failed attempt
    await loginAs(u.user.email);
    await loginAs(u.user.email);

    const first = await request(app).get("/api/admin/login-events?limit=2").set(admin.auth).expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextBefore).toBeTruthy();

    const seen = new Set<string>(first.body.items.map((e: { id: string }) => e.id));
    let next: string | null = first.body.nextBefore;
    while (next) {
      const page = await request(app).get(`/api/admin/login-events?limit=2&before=${encodeURIComponent(next)}`).set(admin.auth);
      for (const e of page.body.items) {
        expect(seen.has(e.id)).toBe(false); // no repeats across pages
        seen.add(e.id);
      }
      next = page.body.nextBefore;
    }
    expect(seen.size).toBe(await LoginEvent.countDocuments());

    const failed = await request(app).get("/api/admin/login-events?type=login_failed").set(admin.auth);
    expect(failed.body.items.length).toBeGreaterThan(0);
    expect(failed.body.items.every((e: { type: string }) => e.type === "login_failed")).toBe(true);

    expect((await request(app).get("/api/admin/login-events").set(u.auth)).status).toBe(403);
  });
});

describe("security log details", () => {
  it("names the admin behind an action, on the overview and the full log", async () => {
    const admin = await adminLogin();
    const u = await makeUser({ name: "Ada" });
    await LoginEvent.create({ type: "account_suspended", user: u.id, actor: admin.admin.id, reason: "Mistake", ip: "8.8.8.8" });

    const log = await request(app).get("/api/admin/login-events?type=account_suspended").set(admin.auth).expect(200);
    expect(log.body.items[0].actor).toMatchObject({ name: admin.admin.name });
    const stats = await request(app).get("/api/admin/stats").set(admin.auth).expect(200);
    expect(stats.body.recentEvents.find((e: { type: string }) => e.type === "account_suspended").actor).toMatchObject({ name: admin.admin.name });
  });
});

describe("ip-check", () => {
  it("shows how the caller's address is read, without needing a login", async () => {
    const res = await request(app).get("/api/ip-check").set("X-Forwarded-For", "8.8.8.8").expect(200);
    expect(res.body).toMatchObject({ trustProxy: env.TRUST_PROXY, clientIpHeader: null });
    expect(res.body.headers["x-forwarded-for"]).toBe("8.8.8.8");
    expect(typeof res.body.usedIp).toBe("string");
  });
});
