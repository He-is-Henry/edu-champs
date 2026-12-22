import request from "supertest";
import { describe, expect, it } from "vitest";
import { Attendance } from "../../src/models/Attendance";
import { Cohort } from "../../src/models/Cohort";
import { Enrollment } from "../../src/models/Enrollment";
import { User } from "../../src/models/User";
import { adminLogin, app, enroll, loginAs, makeCohort, makeUser, studentLogin, useTestDb } from "./helpers";

useTestDb();

describe("admin access control", () => {
  it("rejects students and anonymous callers", async () => {
    const student = await studentLogin();
    expect((await request(app).get("/api/admin/stats").set(student.auth)).status).toBe(403);
    expect((await request(app).get("/api/admin/stats")).status).toBe(401);
    expect((await request(app).get("/api/admin/users").set(student.auth)).status).toBe(403);
  });

  it("lets admins in", async () => {
    const admin = await adminLogin();
    expect((await request(app).get("/api/admin/stats").set(admin.auth)).status).toBe(200);
  });
});

describe("cohorts", () => {
  it("creates a cohort with a ready-to-share invite code", async () => {
    const admin = await adminLogin();
    const res = await request(app)
      .post("/api/admin/cohorts")
      .set(admin.auth)
      .send({ name: "Edu-Champs 6.0", sprints: [{ name: "Sprint 1" }] });
    expect(res.status).toBe(201);
    expect(res.body.slug).toBe("edu-champs-6-0");
    expect(res.body.invite.code).toMatch(/^[A-Z2-9]{10}$/);
    expect(res.body.invite.enabled).toBe(true);
  });

  it("refuses a duplicate slug", async () => {
    const admin = await adminLogin();
    await request(app).post("/api/admin/cohorts").set(admin.auth).send({ name: "Same Name" });
    const res = await request(app).post("/api/admin/cohorts").set(admin.auth).send({ name: "Same Name" });
    expect(res.status).toBe(409);
  });

  it("can disable, re-enable and regenerate the invite code", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const oldCode = cohort.invite!.code!;

    await request(app).put(`/api/admin/cohorts/${cohort.id}/invite`).set(admin.auth).send({ enabled: false });
    const blocked = await request(app)
      .post("/api/auth/signup")
      .send({ inviteCode: oldCode, name: "Late Joiner", email: "late@example.com", password: "Sup3rSecret!", country: "Ghana" });
    expect(blocked.status).toBe(400);

    const regen = await request(app)
      .put(`/api/admin/cohorts/${cohort.id}/invite`)
      .set(admin.auth)
      .send({ enabled: true, regenerate: true });
    expect(regen.body.code).not.toBe(oldCode);
    expect((await Cohort.findById(cohort.id))?.invite?.enabled).toBe(true);

    const oldNowFails = await request(app)
      .post("/api/auth/signup")
      .send({ inviteCode: oldCode, name: "Late Joiner", email: "late@example.com", password: "Sup3rSecret!", country: "Ghana" });
    expect(oldNowFails.status).toBe(400);
  });

  it("lists cohorts with member counts", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const s = await makeUser();
    await enroll(s._id, cohort._id);
    const res = await request(app).get("/api/admin/cohorts").set(admin.auth);
    expect(res.body.items[0].members).toBe(1);
  });
});

describe("teams and members", () => {
  it("creates teams and assigns members, only from the same cohort", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const other = await makeCohort("Other");
    const student = await makeUser();
    await enroll(student._id, cohort._id);

    const team = await request(app)
      .post(`/api/admin/cohorts/${cohort.id}/teams`)
      .set(admin.auth)
      .send({ name: "Team Spinboard", project: "Gift Spinboard" });
    expect(team.status).toBe(201);

    const assign = await request(app)
      .patch(`/api/admin/cohorts/${cohort.id}/members/${student.id}`)
      .set(admin.auth)
      .send({ team: team.body.id });
    expect(assign.status).toBe(200);
    expect(String(assign.body.team)).toBe(team.body.id);

    const foreign = await request(app)
      .post(`/api/admin/cohorts/${other.id}/teams`)
      .set(admin.auth)
      .send({ name: "Foreign" });
    const bad = await request(app)
      .patch(`/api/admin/cohorts/${cohort.id}/members/${student.id}`)
      .set(admin.auth)
      .send({ team: foreign.body.id });
    expect(bad.status).toBe(400);
  });

  it("unassigns members when a team is deleted", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const student = await makeUser();
    const team = await request(app)
      .post(`/api/admin/cohorts/${cohort.id}/teams`)
      .set(admin.auth)
      .send({ name: "Temp" });
    await enroll(student._id, cohort._id, { team: team.body.id });
    await request(app).delete(`/api/admin/teams/${team.body.id}`).set(admin.auth);
    expect((await Enrollment.findOne({ user: student._id }))?.team).toBeNull();
  });
});

describe("class sessions and attendance", () => {
  const sessionBody = {
    title: "Day 2: JavaScript",
    kind: "live",
    startsAt: "2026-12-22T18:00:00.000Z",
    endsAt: "2026-12-22T19:00:00.000Z",
    meetUrl: "https://meet.google.com/abc-defg-hij",
  };

  it("creates, edits and deletes a session", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const created = await request(app)
      .post(`/api/admin/cohorts/${cohort.id}/sessions`)
      .set(admin.auth)
      .send(sessionBody);
    expect(created.status).toBe(201);

    const patched = await request(app)
      .patch(`/api/admin/class-sessions/${created.body.id}`)
      .set(admin.auth)
      .send({ recordingUrl: "https://youtu.be/xyz" });
    expect(patched.status).toBe(200);
    expect(patched.body.recordingUrl).toBe("https://youtu.be/xyz");
    expect(patched.body.title).toBe(sessionBody.title);

    expect((await request(app).delete(`/api/admin/class-sessions/${created.body.id}`).set(admin.auth)).status).toBe(200);
  });

  it("rejects a session that ends before it starts", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const res = await request(app)
      .post(`/api/admin/cohorts/${cohort.id}/sessions`)
      .set(admin.auth)
      .send({ ...sessionBody, endsAt: "2026-12-22T17:00:00.000Z" });
    expect(res.status).toBe(400);
  });

  it("marks attendance, updates it without duplicating, and rejects non-members", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const a = await makeUser({ name: "A" });
    const b = await makeUser({ name: "B" });
    const outsider = await makeUser({ name: "Outsider" });
    await enroll(a._id, cohort._id);
    await enroll(b._id, cohort._id);
    const session = await request(app)
      .post(`/api/admin/cohorts/${cohort.id}/sessions`)
      .set(admin.auth)
      .send(sessionBody);
    const url = `/api/admin/class-sessions/${session.body.id}/attendance`;

    const first = await request(app).put(url).set(admin.auth).send({
      records: [
        { userId: a.id, status: "present" },
        { userId: b.id, status: "absent" },
      ],
    });
    expect(first.body.saved).toBe(2);

    await request(app).put(url).set(admin.auth).send({ records: [{ userId: b.id, status: "late" }] });
    expect(await Attendance.countDocuments({ session: session.body.id })).toBe(2);

    const roster = await request(app).get(url).set(admin.auth);
    const statusOf = (name: string) =>
      roster.body.items.find((i: { user: { name: string } }) => i.user.name === name).status;
    expect(statusOf("A")).toBe("present");
    expect(statusOf("B")).toBe("late");

    const bad = await request(app)
      .put(url)
      .set(admin.auth)
      .send({ records: [{ userId: outsider.id, status: "present" }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("NOT_A_MEMBER");
  });
});

describe("user management", () => {
  it("filters users by search, cohort and country", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const ng = await makeUser({ name: "Chidi Okafor", country: "Nigeria" });
    await makeUser({ name: "Kofi Mensah", country: "Ghana" });
    await enroll(ng._id, cohort._id);

    const byName = await request(app).get("/api/admin/users?q=kofi").set(admin.auth);
    expect(byName.body.items.map((u: { name: string }) => u.name)).toEqual(["Kofi Mensah"]);

    const byCohort = await request(app).get(`/api/admin/users?cohort=${cohort.id}`).set(admin.auth);
    expect(byCohort.body.total).toBe(1);

    const byCountry = await request(app).get("/api/admin/users?country=ghana").set(admin.auth);
    expect(byCountry.body.total).toBe(1);
  });

  it("treats the search text literally (no regex injection)", async () => {
    const admin = await adminLogin();
    await makeUser({ name: "Normal Person" });
    const res = await request(app).get("/api/admin/users?q=.*").set(admin.auth);
    expect(res.body.total).toBe(0);
  });

  it("creates a user with a one-time temporary password they must change", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort();
    const res = await request(app)
      .post("/api/admin/users")
      .set(admin.auth)
      .send({ name: "Manual Student", email: "manual@example.com", country: "Kenya", cohortId: cohort.id });
    expect(res.status).toBe(201);
    expect(res.body.tempPassword).toBeTruthy();
    expect(res.body.user.mustChangePassword).toBe(true);
    expect(await Enrollment.countDocuments({ cohort: cohort._id })).toBe(1);

    const login = await loginAs("manual@example.com", { password: res.body.tempPassword });
    expect(login.res.status).toBe(200);
    expect(login.res.body.user.mustChangePassword).toBe(true);
  });

  it("suspending a user ends their sessions and blocks login; reactivating restores access", async () => {
    const admin = await adminLogin();
    const student = await makeUser();
    const session = await loginAs(student.email);

    const res = await request(app).patch(`/api/admin/users/${student.id}`).set(admin.auth).send({ status: "suspended" });
    expect(res.status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(session.auth)).status).toBe(401);
    expect((await loginAs(student.email)).res.status).toBe(403);

    await request(app).patch(`/api/admin/users/${student.id}`).set(admin.auth).send({ status: "active" });
    expect((await loginAs(student.email)).res.status).toBe(200);
  });

  it("stops admins from suspending or demoting themselves", async () => {
    const admin = await adminLogin();
    const a = await request(app).patch(`/api/admin/users/${admin.admin.id}`).set(admin.auth).send({ status: "suspended" });
    const b = await request(app).patch(`/api/admin/users/${admin.admin.id}`).set(admin.auth).send({ role: "student" });
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
    expect((await User.findById(admin.admin.id))?.role).toBe("admin");
  });

  it("resets a password, revokes sessions, and forces a change on next login", async () => {
    const admin = await adminLogin();
    const student = await makeUser();
    const old = await loginAs(student.email);

    const res = await request(app).post(`/api/admin/users/${student.id}/reset-password`).set(admin.auth);
    expect(res.status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(old.auth)).status).toBe(401);
    expect((await loginAs(student.email)).res.status).toBe(401);
    const fresh = await loginAs(student.email, { password: res.body.tempPassword });
    expect(fresh.res.body.user.mustChangePassword).toBe(true);
  });

  it("reports stats including a country breakdown", async () => {
    const admin = await adminLogin();
    await makeUser({ country: "Nigeria" });
    await makeUser({ country: "Nigeria" });
    await makeUser({ country: "Ghana" });
    const res = await request(app).get("/api/admin/stats").set(admin.auth);
    expect(res.body.byCountry[0]).toEqual({ country: "Nigeria", count: 3 }); // admin helper is Nigerian too
    expect(res.body.students).toBe(3);
    expect(res.body.activeSessions).toBeGreaterThanOrEqual(1);
  });
});
