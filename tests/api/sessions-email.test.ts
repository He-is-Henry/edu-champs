import request from "supertest";
import { describe, expect, it } from "vitest";
import { Attendance } from "../../src/models/Attendance";
import { ClassSession } from "../../src/models/ClassSession";
import { User } from "../../src/models/User";
import { adminLogin, app, enroll, loginAs, makeCohort, PASSWORD, studentLogin, useTestDb } from "./helpers";

useTestDb();

const MIN = 60_000;
const sessionAt = (cohortId: string, offsetMin: number, extra: Record<string, unknown> = {}) =>
  ClassSession.create({
    cohort: cohortId,
    title: "Class",
    startsAt: new Date(Date.now() + offsetMin * MIN),
    endsAt: new Date(Date.now() + (offsetMin + 60) * MIN),
    meetUrl: "https://meet.example.com/abc",
    ...extra,
  });

async function setup() {
  const cohort = await makeCohort();
  const s = await studentLogin();
  await enroll(s.user.id, cohort.id);
  return { cohort, s };
}
const join = (cohortId: string, sid: string, auth: { Authorization: string }) =>
  request(app).post(`/api/cohorts/${cohortId}/sessions/${sid}/join`).set(auth);

describe("join window", () => {
  it("hides the meeting link from students in the cohort payload but tells them when it opens", async () => {
    const { cohort, s } = await setup();
    await sessionAt(cohort.id, 120);
    const res = await request(app).get(`/api/cohorts/${cohort.id}`).set(s.auth);
    const item = res.body.sessions[0];
    expect(item.meetUrl).toBeUndefined();
    expect(item.hasMeetLink).toBe(true);
    expect(item.joinOpen).toBe(false);
    expect(new Date(item.joinOpensAt).getTime()).toBe(new Date(item.startsAt).getTime() - 10 * MIN);
    expect(new Date(item.joinClosesAt).getTime()).toBe(new Date(item.startsAt).getTime() + 20 * MIN);
    expect(JSON.stringify(res.body)).not.toContain("meet.example.com");
  });

  it("admins still see the link", async () => {
    const { cohort } = await setup();
    await sessionAt(cohort.id, 120);
    const admin = await adminLogin();
    const res = await request(app).get(`/api/cohorts/${cohort.id}`).set(admin.auth);
    expect(res.body.sessions[0].meetUrl).toBe("https://meet.example.com/abc");
  });

  it("refuses to hand out the link too early or too late", async () => {
    const { cohort, s } = await setup();
    const early = await sessionAt(cohort.id, 11);
    const late = await sessionAt(cohort.id, -21);
    for (const x of [early, late]) {
      const res = await join(cohort.id, x.id, s.auth);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("JOIN_CLOSED");
      expect(JSON.stringify(res.body)).not.toContain("meet.example.com");
    }
    expect(await Attendance.countDocuments()).toBe(0);
  });

  it("opens 10 minutes before and stays open until 20 minutes after the start", async () => {
    const { cohort, s } = await setup();
    const before = await sessionAt(cohort.id, 9);
    const after = await sessionAt(cohort.id, -19);
    expect((await join(cohort.id, before.id, s.auth)).body.url).toBe("https://meet.example.com/abc");
    expect((await join(cohort.id, after.id, s.auth)).status).toBe(200);
  });

  it("marks the student present automatically, once, keeping the first join time", async () => {
    const { cohort, s } = await setup();
    const sess = await sessionAt(cohort.id, 0);
    await join(cohort.id, sess.id, s.auth);
    const first = await Attendance.findOne({ session: sess.id, user: s.user.id });
    expect(first).toMatchObject({ status: "present", source: "auto" });
    await join(cohort.id, sess.id, s.auth);
    await join(cohort.id, sess.id, s.auth);
    expect(await Attendance.countDocuments({ session: sess.id })).toBe(1);
    const again = await Attendance.findOne({ session: sess.id, user: s.user.id });
    expect(again?.joinedAt?.getTime()).toBe(first?.joinedAt?.getTime());
  });

  it("never overwrites a mark an admin set by hand", async () => {
    const { cohort, s } = await setup();
    const sess = await sessionAt(cohort.id, 0);
    await Attendance.create({ session: sess.id, user: s.user.id, status: "excused", source: "manual" });
    await join(cohort.id, sess.id, s.auth);
    expect((await Attendance.findOne({ session: sess.id }))?.status).toBe("excused");
  });

  it("lets an admin correct an automatic mark by hand, which then sticks", async () => {
    const { cohort, s } = await setup();
    const admin = await adminLogin();
    const sess = await sessionAt(cohort.id, 0);
    await join(cohort.id, sess.id, s.auth);
    await request(app)
      .put(`/api/admin/class-sessions/${sess.id}/attendance`)
      .set(admin.auth)
      .send({ records: [{ userId: s.user.id, status: "late" }] });
    await join(cohort.id, sess.id, s.auth);
    expect(await Attendance.findOne({ session: sess.id })).toMatchObject({ status: "late", source: "manual" });
    const roster = await request(app).get(`/api/admin/class-sessions/${sess.id}/attendance`).set(admin.auth);
    expect(roster.body.items[0]).toMatchObject({ status: "late", source: "manual" });
  });

  it("refuses people outside the cohort, removed members, and sessions with no link", async () => {
    const { cohort, s } = await setup();
    const sess = await sessionAt(cohort.id, 0);
    const outsider = await studentLogin();
    expect((await join(cohort.id, sess.id, outsider.auth)).status).toBe(403);
    const none = await sessionAt(cohort.id, 0, { meetUrl: undefined });
    expect((await join(cohort.id, none.id, s.auth)).status).toBe(404);
    const admin = await adminLogin();
    await request(app).post(`/api/admin/cohorts/${cohort.id}/members/${s.user.id}/remove`).set(admin.auth).send({ reason: "Testing" });
    expect((await join(cohort.id, sess.id, s.auth)).status).toBe(403);
  });

  it("lets an admin open the link at any time without being marked present", async () => {
    const { cohort } = await setup();
    const admin = await adminLogin();
    const sess = await sessionAt(cohort.id, 300);
    const res = await join(cohort.id, sess.id, admin.auth);
    expect(res.status).toBe(200);
    expect(await Attendance.countDocuments()).toBe(0);
  });
});

describe("changing your email", () => {
  const change = (auth: { Authorization: string }, body: object) => request(app).post("/api/auth/change-email").set(auth).send(body);

  it("needs the current password", async () => {
    const s = await studentLogin();
    const res = await change(s.auth, { currentPassword: "wrong-password", newEmail: "new@example.com" });
    expect(res.status).toBe(400);
    expect((await User.findById(s.user.id))?.email).toBe(s.user.email);
  });

  it("changes the email, signs out other devices, keeps this one, and records the old address", async () => {
    const s = await studentLogin();
    const other = await loginAs(s.user.email);
    const res = await change(s.auth, { currentPassword: PASSWORD, newEmail: "New@Example.com" });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("new@example.com");
    expect(res.body.otherSessionsRevoked).toBeGreaterThanOrEqual(1);
    const saved = await User.findById(s.user.id);
    expect(saved?.previousEmail).toBe(s.user.email);
    expect(saved?.emailChangedAt).toBeInstanceOf(Date);
    expect((await request(app).get("/api/auth/me").set(s.auth)).status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(other.auth)).status).toBe(401);
    expect((await loginAs("new@example.com")).res.status).toBe(200);
    expect((await request(app).post("/api/auth/login").send({ email: s.user.email, password: PASSWORD })).status).toBe(401);
    const history = await request(app).get("/api/auth/login-history").set(s.auth);
    expect(history.body.items.some((e: { type: string }) => e.type === "email_changed")).toBe(true);
  });

  it("refuses an address another account already uses, and the same address", async () => {
    const a = await studentLogin();
    const b = await studentLogin();
    expect((await change(a.auth, { currentPassword: PASSWORD, newEmail: b.user.email })).status).toBe(409);
    expect((await change(a.auth, { currentPassword: PASSWORD, newEmail: a.user.email })).status).toBe(400);
    expect((await change(a.auth, { currentPassword: PASSWORD, newEmail: "not-an-email" })).status).toBe(400);
  });

  it("requires login", async () => {
    expect((await request(app).post("/api/auth/change-email").send({ currentPassword: PASSWORD, newEmail: "x@example.com" })).status).toBe(401);
  });
});
