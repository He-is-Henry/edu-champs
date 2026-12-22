import request from "supertest";
import { describe, expect, it } from "vitest";
import { Attendance } from "../../src/models/Attendance";
import { ClassSession } from "../../src/models/ClassSession";
import { Enrollment } from "../../src/models/Enrollment";
import { Team } from "../../src/models/Team";
import { adminLogin, app, enroll, makeCohort, studentLogin, useTestDb } from "./helpers";

useTestDb();

describe("joining more than one cohort", () => {
  it("lets an existing user join another cohort with its invite code", async () => {
    const first = await makeCohort("Edu-Champs 4.0");
    const second = await makeCohort("Edu-Champs 5.0");
    const { user, auth } = await studentLogin();
    await enroll(user._id, first._id);

    const res = await request(app).post("/api/auth/join").set(auth).send({ inviteCode: second.invite!.code });
    expect(res.status).toBe(201);
    expect(await Enrollment.countDocuments({ user: user._id })).toBe(2);

    const mine = await request(app).get("/api/cohorts/mine").set(auth);
    expect(mine.body.items.map((e: { cohort: { name: string } }) => e.cohort.name).sort()).toEqual([
      "Edu-Champs 4.0",
      "Edu-Champs 5.0",
    ]);
  });

  it("refuses to join the same cohort twice", async () => {
    const cohort = await makeCohort();
    const { user, auth } = await studentLogin();
    await enroll(user._id, cohort._id);
    const res = await request(app).post("/api/auth/join").set(auth).send({ inviteCode: cohort.invite!.code });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("ALREADY_ENROLLED");
  });

  it("rejects a bad code", async () => {
    const { auth } = await studentLogin();
    const res = await request(app).post("/api/auth/join").set(auth).send({ inviteCode: "WRONGCODE1" });
    expect(res.body.error.code).toBe("INVALID_INVITE");
  });
});

describe("GET /api/cohorts/:id", () => {
  it("is only visible to members and admins", async () => {
    const cohort = await makeCohort();
    const outsider = await studentLogin();
    const res = await request(app).get(`/api/cohorts/${cohort.id}`).set(outsider.auth);
    expect(res.status).toBe(403);

    const admin = await adminLogin();
    expect((await request(app).get(`/api/cohorts/${cohort.id}`).set(admin.auth)).status).toBe(200);
  });

  it("returns 404 for a malformed id rather than a server error", async () => {
    const { auth } = await studentLogin();
    expect((await request(app).get("/api/cohorts/not-an-id").set(auth)).status).toBe(404);
  });

  it("never leaks the invite code to students", async () => {
    const cohort = await makeCohort();
    const { user, auth } = await studentLogin();
    await enroll(user._id, cohort._id);
    const res = await request(app).get(`/api/cohorts/${cohort.id}`).set(auth);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(cohort.invite!.code!);
  });

  it("shows the member's team, teammates, schedule and attendance", async () => {
    const cohort = await makeCohort();
    const team = await Team.create({ cohort: cohort._id, name: "Team Chat Santa", project: "Chat Santa" });
    const me = await studentLogin({ name: "Me" });
    const mate = await studentLogin({ name: "Mate" });
    await enroll(me.user._id, cohort._id, { team: team._id });
    await enroll(mate.user._id, cohort._id, { team: team._id });

    const past = await ClassSession.create({
      cohort: cohort._id,
      title: "Day 1",
      startsAt: new Date(Date.now() - 2 * 3600_000),
      endsAt: new Date(Date.now() - 3600_000),
    });
    await ClassSession.create({
      cohort: cohort._id,
      title: "Day 2",
      startsAt: new Date(Date.now() + 3600_000),
      endsAt: new Date(Date.now() + 2 * 3600_000),
    });
    await Attendance.create({ session: past._id, user: me.user._id, status: "present" });

    const res = await request(app).get(`/api/cohorts/${cohort.id}`).set(me.auth);
    expect(res.body.team.name).toBe("Team Chat Santa");
    expect(res.body.teammates.map((m: { name: string }) => m.name).sort()).toEqual(["Mate", "Me"]);
    expect(res.body.sessions.map((s: { title: string }) => s.title)).toEqual(["Day 1", "Day 2"]);
    expect(res.body.sessions[0].myAttendance).toBe("present");
    expect(res.body.attendance).toEqual({ attended: 1, heldSoFar: 1, total: 2 });
  });
});
