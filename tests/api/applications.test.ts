import request from "supertest";
import { describe, expect, it } from "vitest";
import { Application } from "../../src/models/Application";
import { Cohort } from "../../src/models/Cohort";
import { Enrollment } from "../../src/models/Enrollment";
import { User } from "../../src/models/User";
import { adminLogin, app, enroll, loginAs, makeCohort, makeUser, PASSWORD, studentLogin, useTestDb } from "./helpers";

useTestDb();

const openCohort = (name = "Open Cohort", extra: Record<string, unknown> = {}) =>
  makeCohort(name, { applications: { open: true }, ...extra });

const form = (over: Record<string, unknown> = {}) => ({
  level: "beginner",
  motivation: "I want to take part and learn with a team over the holidays.",
  ...over,
});

const apply = (slug: string, auth: { Authorization: string }, body = form()) =>
  request(app).post(`/api/public/cohorts/${slug}/apply`).set(auth).send(body);

describe("public cohort listing", () => {
  it("shows only cohorts that are open for applications, without private details", async () => {
    const open = await openCohort("Open One");
    await makeCohort("Closed One");
    await openCohort("Finished", { status: "completed" });
    await openCohort("Past Deadline", { applications: { open: true, closesAt: new Date(Date.now() - 1000) } });

    const res = await request(app).get("/api/public/cohorts");
    expect(res.status).toBe(200);
    expect(res.body.items.map((c: { name: string }) => c.name)).toEqual(["Open One"]);
    expect(res.body.items[0].invite).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(open.invite!.code!);
  });

  it("404s for a cohort that is not accepting applications", async () => {
    const closed = await makeCohort("Closed");
    const res = await request(app).get(`/api/public/cohorts/${closed.slug}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("COHORT_CLOSED");
  });
});

describe("applying (account required)", () => {
  it("rejects anonymous applications", async () => {
    const cohort = await openCohort();
    const res = await request(app).post(`/api/public/cohorts/${cohort.slug}/apply`).send(form());
    expect(res.status).toBe(401);
    expect(await Application.countDocuments()).toBe(0);
  });

  it("takes name, email and country from the account, not from the form", async () => {
    const cohort = await openCohort();
    const s = await studentLogin({ name: "Real Name", email: "real@example.com", country: "Ghana" });
    const res = await apply(cohort.slug, s.auth, form({ name: "Fake", email: "fake@example.com" }) as never);
    expect(res.status).toBe(201);
    const saved = await Application.findOne();
    expect(saved).toMatchObject({ name: "Real Name", email: "real@example.com", country: "Ghana", status: "pending" });
    expect(String(saved?.user)).toBe(s.user.id);
  });

  it("validates the form", async () => {
    const cohort = await openCohort();
    const s = await studentLogin();
    expect((await apply(cohort.slug, s.auth, form({ motivation: "too short" }))).status).toBe(400);
    expect((await apply(cohort.slug, s.auth, form({ level: "wizard" }))).status).toBe(400);
    expect(await Application.countDocuments()).toBe(0);
  });

  it("refuses a closed cohort", async () => {
    const closed = await makeCohort("Closed");
    const s = await studentLogin();
    expect((await apply(closed.slug, s.auth)).status).toBe(404);
  });

  it("refuses a second pending application", async () => {
    const cohort = await openCohort();
    const s = await studentLogin();
    await apply(cohort.slug, s.auth);
    const again = await apply(cohort.slug, s.auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ALREADY_APPLIED");
  });

  it("refuses someone who is already in the cohort, or was removed from it", async () => {
    const cohort = await openCohort();
    const member = await studentLogin();
    await enroll(member.user.id, cohort.id);
    expect((await apply(cohort.slug, member.auth)).body.error.code).toBe("ALREADY_ENROLLED");

    const removed = await studentLogin();
    await enroll(removed.user.id, cohort.id, { status: "removed" });
    expect((await apply(cohort.slug, removed.auth)).status).toBe(403);
  });

  it("lets a rejected person apply again, and lists their own applications", async () => {
    const cohort = await openCohort();
    const admin = await adminLogin();
    const s = await studentLogin();
    await apply(cohort.slug, s.auth);
    const a = await Application.findOne();
    await request(app).post(`/api/admin/applications/${a!.id}/reject`).set(admin.auth).send({});
    expect((await apply(cohort.slug, s.auth)).status).toBe(201);
    const mine = await request(app).get("/api/public/my-applications").set(s.auth);
    expect(mine.body.items.map((i: { status: string }) => i.status).sort()).toEqual(["pending", "rejected"]);
  });
});

describe("admin review", () => {
  it("requires an admin", async () => {
    const cohort = await openCohort();
    const student = await studentLogin();
    expect((await request(app).get(`/api/admin/cohorts/${cohort.id}/applications`)).status).toBe(401);
    expect((await request(app).get(`/api/admin/cohorts/${cohort.id}/applications`).set(student.auth)).status).toBe(403);
  });

  it("lists applications with status counts", async () => {
    const cohort = await openCohort();
    const admin = await adminLogin();
    const a = await studentLogin();
    const b = await studentLogin();
    await apply(cohort.slug, a.auth);
    await apply(cohort.slug, b.auth);
    const second = await Application.findOne({ user: b.user.id });
    await request(app).post(`/api/admin/applications/${second!.id}/reject`).set(admin.auth).send({ reason: "Full" });

    const all = await request(app).get(`/api/admin/cohorts/${cohort.id}/applications`).set(admin.auth);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.counts).toEqual({ pending: 1, enrolled: 0, rejected: 1 });
    const pending = await request(app).get(`/api/admin/cohorts/${cohort.id}/applications?status=pending`).set(admin.auth);
    expect(pending.body.items).toHaveLength(1);
  });

  it("accepting enrols the applicant and gives them a student ID", async () => {
    const cohort = await openCohort("Edu Champs 9");
    const admin = await adminLogin();
    const s = await studentLogin();
    await apply(cohort.slug, s.auth);
    const a = await Application.findOne();
    const res = await request(app).post(`/api/admin/applications/${a!.id}/accept`).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.application.status).toBe("enrolled");
    expect(res.body.studentId).toMatch(/^EC9\w*-0001$/);
    const enrollment = await Enrollment.findOne({ user: s.user.id, cohort: cohort.id });
    expect(enrollment).toMatchObject({ status: "active", studentId: res.body.studentId });
    const mine = await request(app).get("/api/cohorts/mine").set(s.auth);
    expect(mine.body.items[0].studentId).toBe(res.body.studentId);
  });

  it("will not enrol someone an admin removed, or whose account is suspended", async () => {
    const cohort = await openCohort();
    const admin = await adminLogin();
    const removed = await makeUser();
    await enroll(removed.id, cohort.id, { status: "removed" });
    const suspended = await makeUser({ status: "suspended" });
    for (const u of [removed, suspended]) {
      await Application.create({ cohort: cohort.id, user: u.id, name: u.name, email: u.email, country: "Ghana", level: "beginner", motivation: "x".repeat(25) });
    }
    for (const u of [removed, suspended]) {
      const a = await Application.findOne({ user: u.id });
      const res = await request(app).post(`/api/admin/applications/${a!.id}/accept`).set(admin.auth);
      expect([403, 409]).toContain(res.status);
    }
    expect((await Enrollment.findOne({ user: removed.id }))?.status).toBe("removed");
    expect(await Enrollment.exists({ user: suspended.id })).toBeNull();
  });

  it("rejects with an optional reason; a rejected person can still be accepted later", async () => {
    const cohort = await openCohort();
    const admin = await adminLogin();
    const s = await studentLogin();
    await apply(cohort.slug, s.auth);
    const a = await Application.findOne();
    const rej = await request(app).post(`/api/admin/applications/${a!.id}/reject`).set(admin.auth).send({ reason: "Cohort is full" });
    expect(rej.body).toMatchObject({ status: "rejected", rejectionReason: "Cohort is full" });
    const acc = await request(app).post(`/api/admin/applications/${a!.id}/accept`).set(admin.auth);
    expect(acc.body.application.status).toBe("enrolled");
    expect(acc.body.application.rejectionReason).toBeUndefined();
  });

  it("cannot reject or re-accept an enrolled student", async () => {
    const cohort = await openCohort();
    const admin = await adminLogin();
    const s = await studentLogin();
    await apply(cohort.slug, s.auth);
    const a = await Application.findOne();
    await request(app).post(`/api/admin/applications/${a!.id}/accept`).set(admin.auth);
    expect((await request(app).post(`/api/admin/applications/${a!.id}/reject`).set(admin.auth).send({})).status).toBe(409);
    expect((await request(app).post(`/api/admin/applications/${a!.id}/accept`).set(admin.auth)).status).toBe(409);
    expect(await Enrollment.countDocuments({ user: s.user.id })).toBe(1);
  });

  it("opens and closes applications and sets a deadline", async () => {
    const admin = await adminLogin();
    const cohort = await makeCohort("Switchable");
    expect((await request(app).get(`/api/public/cohorts/${cohort.slug}`)).status).toBe(404);
    const open = await request(app)
      .put(`/api/admin/cohorts/${cohort.id}/applications-settings`)
      .set(admin.auth)
      .send({ open: true, closesAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect(open.body.applications.open).toBe(true);
    expect((await request(app).get(`/api/public/cohorts/${cohort.slug}`)).status).toBe(200);
    await request(app).put(`/api/admin/cohorts/${cohort.id}/applications-settings`).set(admin.auth).send({ open: false });
    expect((await request(app).get(`/api/public/cohorts/${cohort.slug}`)).status).toBe(404);
  });

  it("reports pending applications in stats and the cohort list", async () => {
    const cohort = await openCohort();
    const admin = await adminLogin();
    const s = await studentLogin();
    await apply(cohort.slug, s.auth);
    expect((await request(app).get("/api/admin/stats").set(admin.auth)).body.pendingApplications).toBe(1);
    const list = await request(app).get("/api/admin/cohorts").set(admin.auth);
    expect(list.body.items.find((c: { id: string }) => c.id === cohort.id).pendingApplications).toBe(1);
  });
});

describe("open signup", () => {
  const base = { name: "New Person", password: PASSWORD, country: "Ghana" };

  it("lets anyone sign up with no code: an account, no cohort", async () => {
    const res = await request(app).post("/api/auth/signup").send({ ...base, email: "no@example.com" });
    expect(res.status).toBe(201);
    const user = await User.findOne({ email: "no@example.com" });
    expect(await Enrollment.countDocuments({ user: user!.id })).toBe(0);
    const s = await loginAs("no@example.com");
    expect((await request(app).get("/api/cohorts/mine").set(s.auth)).body.items).toEqual([]);
  });

  it("with a valid code also joins that cohort and gets a student ID", async () => {
    const cohort = await makeCohort("Direct Group");
    const res = await request(app).post("/api/auth/signup").send({ ...base, email: "dan@example.com", inviteCode: cohort.invite!.code });
    expect(res.status).toBe(201);
    const user = await User.findOne({ email: "dan@example.com" });
    const e = await Enrollment.findOne({ user: user!.id });
    expect(e?.studentId).toMatch(/^DG\w*-0001$/);
  });

  it("rejects a wrong code instead of silently ignoring it", async () => {
    const res = await request(app).post("/api/auth/signup").send({ ...base, email: "typo@example.com", inviteCode: "WRONGCODE1" });
    expect(res.status).toBe(400);
    expect(await User.exists({ email: "typo@example.com" })).toBeNull();
  });

  it("stores a valid timezone at signup and rejects an invalid one", async () => {
    const ok = await request(app).post("/api/auth/signup").send({ ...base, email: "tz@example.com", timezone: "Asia/Manila" });
    expect(ok.status).toBe(201);
    expect(ok.body.user.timezone).toBe("Asia/Manila");
    const bad = await request(app).post("/api/auth/signup").send({ ...base, email: "tz2@example.com", timezone: "Mars/Olympus" });
    expect(bad.status).toBe(400);
  });
});

describe("student IDs", () => {
  it("are unique and sequential within a cohort, whichever way people join", async () => {
    const cohort = await openCohort("Edu Champs 7");
    const admin = await adminLogin();
    const viaCode = await studentLogin();
    const viaApply = await studentLogin();
    const viaAdmin = await request(app)
      .post("/api/admin/users")
      .set(admin.auth)
      .send({ name: "Made By Admin", email: "made@example.com", cohortId: cohort.id });

    await request(app).post("/api/auth/join").set(viaCode.auth).send({ inviteCode: cohort.invite!.code });
    await apply(cohort.slug, viaApply.auth);
    const a = await Application.findOne({ user: viaApply.user.id });
    await request(app).post(`/api/admin/applications/${a!.id}/accept`).set(admin.auth);

    expect(viaAdmin.status).toBe(201);
    const ids = (await Enrollment.find({ cohort: cohort.id }).sort({ createdAt: 1 })).map((e) => e.studentId);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => /^EC7\w*-000[1-3]$/.test(id!))).toBe(true);
    expect((await Cohort.findById(cohort.id))?.studentSeq).toBe(3);
  });

  it("are kept when someone is removed and restored", async () => {
    const cohort = await openCohort();
    const admin = await adminLogin();
    const s = await studentLogin();
    await request(app).post("/api/auth/join").set(s.auth).send({ inviteCode: cohort.invite!.code });
    const before = (await Enrollment.findOne({ user: s.user.id }))!.studentId;
    await request(app).post(`/api/admin/cohorts/${cohort.id}/members/${s.user.id}/remove`).set(admin.auth).send({ reason: "Testing" });
    await request(app).post(`/api/admin/cohorts/${cohort.id}/members/${s.user.id}/restore`).set(admin.auth);
    expect((await Enrollment.findOne({ user: s.user.id }))!.studentId).toBe(before);
  });
});

describe("timezone", () => {
  it("can be changed on the account, and invalid zones are refused", async () => {
    const s = await studentLogin();
    const ok = await request(app).patch("/api/auth/me").set(s.auth).send({ timezone: "America/New_York" });
    expect(ok.status).toBe(200);
    expect(ok.body.user.timezone).toBe("America/New_York");
    expect((await User.findById(s.user.id))?.timezone).toBe("America/New_York");
    expect((await request(app).patch("/api/auth/me").set(s.auth).send({ timezone: "Nope/Nowhere" })).status).toBe(400);
    expect((await request(app).patch("/api/auth/me").send({ timezone: "UTC" })).status).toBe(401);
  });
});
