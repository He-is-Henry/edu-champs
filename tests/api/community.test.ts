import request from "supertest";
import { describe, expect, it } from "vitest";
import { Team } from "../../src/models/Team";
import { adminLogin, app, enroll, makeCohort, makeUser, studentLogin, useTestDb } from "./helpers";

useTestDb();

describe("GET /api/cohorts/:id/members", () => {
  it("lets members see everyone in their cohort, without emails", async () => {
    const cohort = await makeCohort();
    const team = await Team.create({ cohort: cohort._id, name: "Team Spinboard" });
    const me = await studentLogin({ name: "Zainab", country: "Nigeria" });
    const other = await makeUser({ name: "Kofi", country: "Ghana" });
    await enroll(me.user._id, cohort._id);
    await enroll(other._id, cohort._id, { team: team._id });

    const res = await request(app).get(`/api/cohorts/${cohort.id}/members`).set(me.auth);
    expect(res.status).toBe(200);
    expect(res.body.items.map((m: { name: string }) => m.name)).toEqual(["Kofi", "Zainab"]);
    expect(res.body.items[0]).toMatchObject({ country: "Ghana", team: { name: "Team Spinboard" }, isMe: false });
    expect(res.body.items[1].isMe).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain("@example.com");
  });

  it("is closed to people outside the cohort but open to admins", async () => {
    const cohort = await makeCohort();
    const outsider = await studentLogin();
    expect((await request(app).get(`/api/cohorts/${cohort.id}/members`).set(outsider.auth)).status).toBe(403);
    const admin = await adminLogin();
    expect((await request(app).get(`/api/cohorts/${cohort.id}/members`).set(admin.auth)).status).toBe(200);
  });

  it("leaves out withdrawn and suspended people", async () => {
    const cohort = await makeCohort();
    const me = await studentLogin({ name: "Me" });
    const gone = await makeUser({ name: "Withdrew" });
    const banned = await makeUser({ name: "Suspended", status: "suspended" });
    await enroll(me.user._id, cohort._id);
    await enroll(gone._id, cohort._id, { status: "withdrawn" });
    await enroll(banned._id, cohort._id);

    const res = await request(app).get(`/api/cohorts/${cohort.id}/members`).set(me.auth);
    expect(res.body.items.map((m: { name: string }) => m.name)).toEqual(["Me"]);
  });
});

describe("GET /api/profiles/:userId", () => {
  it("shows a cohort-mate's name, country and full cohort history, and nothing private", async () => {
    const shared = await makeCohort("Edu-Champs 5.0");
    const older = await makeCohort("Edu-Champs 2.0", { status: "completed" });
    const me = await studentLogin();
    const mate = await makeUser({ name: "Ngozi", country: "Nigeria" });
    await enroll(me.user._id, shared._id);
    await enroll(mate._id, shared._id);
    await enroll(mate._id, older._id, { status: "completed" });

    const res = await request(app).get(`/api/profiles/${mate.id}`).set(me.auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: "Ngozi", country: "Nigeria" });
    expect(res.body.cohorts.map((c: { name: string }) => c.name).sort()).toEqual(["Edu-Champs 2.0", "Edu-Champs 5.0"]);
    expect(res.body.cohorts.find((c: { name: string }) => c.name === "Edu-Champs 2.0").status).toBe("completed");
    for (const secret of ["email", "passwordHash", "status", "role", "lastLoginAt"]) {
      expect(res.body[secret]).toBeUndefined();
    }
  });

  it("refuses people you share no cohort with", async () => {
    const a = await makeCohort("A");
    const b = await makeCohort("B");
    const me = await studentLogin();
    const stranger = await makeUser();
    await enroll(me.user._id, a._id);
    await enroll(stranger._id, b._id);
    expect((await request(app).get(`/api/profiles/${stranger.id}`).set(me.auth)).status).toBe(403);
  });

  it("allows your own profile and admins, and 404s a bad id", async () => {
    const me = await studentLogin();
    expect((await request(app).get(`/api/profiles/${me.user.id}`).set(me.auth)).status).toBe(200);
    const admin = await adminLogin();
    expect((await request(app).get(`/api/profiles/${me.user.id}`).set(admin.auth)).status).toBe(200);
    expect((await request(app).get("/api/profiles/nope").set(me.auth)).status).toBe(404);
  });

  it("does not expose suspended accounts", async () => {
    const cohort = await makeCohort();
    const me = await studentLogin();
    const banned = await makeUser({ status: "suspended" });
    await enroll(me.user._id, cohort._id);
    await enroll(banned._id, cohort._id);
    expect((await request(app).get(`/api/profiles/${banned.id}`).set(me.auth)).status).toBe(404);
  });
});

describe("admin preview: view as student", () => {
  it("shows the student's own cohorts and reports who is being previewed", async () => {
    const cohort = await makeCohort("Edu-Champs 5.0");
    const admin = await adminLogin();
    const student = await makeUser({ name: "Preview Me" });
    await enroll(student._id, cohort._id);

    const res = await request(app).get("/api/cohorts/mine").set(admin.auth).set("X-View-As", student.id);
    expect(res.status).toBe(200);
    expect(res.body.items.map((e: { cohort: { name: string } }) => e.cohort.name)).toEqual(["Edu-Champs 5.0"]);
    expect(res.body.viewingAs).toMatchObject({ id: student.id, name: "Preview Me" });
  });

  it("applies the student's permissions, not the admin's", async () => {
    const cohort = await makeCohort();
    const admin = await adminLogin();
    const outsider = await makeUser();
    const res = await request(app).get(`/api/cohorts/${cohort.id}`).set(admin.auth).set("X-View-As", outsider.id);
    expect(res.status).toBe(403); // an enrolled-only page, and this student isn't enrolled
  });

  it("is read-only and limited to student pages", async () => {
    const cohort = await makeCohort();
    const admin = await adminLogin();
    const student = await makeUser();
    const asStudent = (r: request.Test) => r.set(admin.auth).set("X-View-As", student.id);

    const write = await asStudent(request(app).post("/api/auth/join").send({ inviteCode: cohort.invite!.code }));
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe("VIEW_AS_READ_ONLY");
    expect((await asStudent(request(app).get("/api/auth/me"))).status).toBe(403);
    expect((await asStudent(request(app).get("/api/admin/stats"))).status).toBe(403);
  });

  it("is ignored when a student sends the header", async () => {
    const cohort = await makeCohort("Mine");
    const me = await studentLogin();
    const other = await makeUser();
    const hidden = await makeCohort("Not Mine");
    await enroll(me.user._id, cohort._id);
    await enroll(other._id, hidden._id);

    const res = await request(app).get("/api/cohorts/mine").set(me.auth).set("X-View-As", other.id);
    expect(res.body.items.map((e: { cohort: { name: string } }) => e.cohort.name)).toEqual(["Mine"]);
    expect(res.body.viewingAs).toBeNull();
  });

  it("returns 404 for an unknown user", async () => {
    const admin = await adminLogin();
    const res = await request(app).get("/api/cohorts/mine").set(admin.auth).set("X-View-As", "64b000000000000000000000");
    expect(res.status).toBe(404);
  });
});
