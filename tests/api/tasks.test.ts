import request from "supertest";
import { describe, expect, it } from "vitest";
import { Task } from "../../src/models/Task";
import { Team } from "../../src/models/Team";
import { runTaskReminders } from "../../src/jobs/reminders";
import { adminLogin, app, enroll, makeCohort, studentLogin, useTestDb } from "./helpers";

useTestDb();

type Auth = { auth: { Authorization: string } };
const link = { repoUrl: "https://github.com/x/y", title: "My work", summary: "What this does, in words." };

async function setup() {
  const cohort = await makeCohort();
  const admin = await adminLogin();
  const team = await Team.create({ cohort: cohort.id, name: "Team A" });
  const a = await studentLogin({ name: "Ada" });
  const b = await studentLogin({ name: "Bola", email: "bola@example.com" });
  await enroll(a.user.id, cohort.id, { team: team.id });
  await enroll(b.user.id, cohort.id, { team: team.id });
  const create = (body: object) => request(app).post(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth).send(body);
  return { cohort, admin, team, a, b, create };
}
const put = (cid: string, tid: string, s: Auth, body: object) => request(app).put(`/api/cohorts/${cid}/tasks/${tid}/submission`).set(s.auth).send(body);
const mine = (cid: string, s: Auth) => request(app).get(`/api/cohorts/${cid}/tasks`).set(s.auth);

describe("creating tasks", () => {
  it("a cohort can have several projects, including more than one final project", async () => {
    const { cohort, admin, create } = await setup();
    await create({ kind: "project", title: "Final project A", isFinal: true, published: true }).then((r) => expect(r.status).toBe(201));
    await create({ kind: "project", title: "Final project B", isFinal: true, published: true });
    await create({ kind: "project", title: "Warm-up project", published: true });
    const list = await request(app).get(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth);
    expect(list.body.items.filter((t: { isFinal: boolean }) => t.isFinal)).toHaveLength(2);
  });

  it("assignments are individual and can't be final, whatever is asked", async () => {
    const { create } = await setup();
    const res = await create({ kind: "assignment", title: "Essay one", mode: "team", isFinal: true });
    expect(res.body).toMatchObject({ mode: "individual", isFinal: false });
  });

  it("is admin-only, and drafts are invisible to students", async () => {
    const { cohort, a, create } = await setup();
    const draft = await create({ kind: "assignment", title: "Not ready" });
    expect((await request(app).post(`/api/admin/cohorts/${cohort.id}/tasks`).set(a.auth).send({ kind: "assignment", title: "Nope" })).status).toBe(403);
    expect((await mine(cohort.id, a)).body.items).toHaveLength(0);
    expect((await put(cohort.id, draft.body.id, a, { summary: "x" })).status).toBe(404);
  });

  it("publishing tells the cohort once", async () => {
    const { cohort, admin, a, create } = await setup();
    const t = await create({ kind: "assignment", title: "Essay one" });
    expect((await request(app).get("/api/notifications").set(a.auth)).body.unread).toBe(0);
    for (const published of [true, false, true]) await request(app).patch(`/api/admin/tasks/${t.body.id}`).set(admin.auth).send({ published });
    const inbox = (await request(app).get("/api/notifications").set(a.auth)).body;
    expect(inbox.unread).toBe(1);
    expect(inbox.items[0].title).toBe("New assignment: Essay one");
    expect(cohort.id).toBeTruthy();
  });

  it("a final project says so in its announcement", async () => {
    const { a, create } = await setup();
    await create({ kind: "project", title: "Capstone", isFinal: true, published: true });
    expect((await request(app).get("/api/notifications").set(a.auth)).body.items[0].title).toBe("New final project: Capstone");
  });
});

describe("handing work in", () => {
  it("assignments are individual: teammates each hand in their own", async () => {
    const { cohort, a, b, create } = await setup();
    const t = (await create({ kind: "assignment", title: "Essay", published: true })).body.id;
    expect((await put(cohort.id, t, a, { summary: "Ada's answer" })).status).toBe(200);
    expect((await mine(cohort.id, b)).body.items[0].status).toBe("not_submitted");
    expect((await put(cohort.id, t, b, { repoUrl: "https://docs.google.com/doc" })).status).toBe(200);
    expect((await mine(cohort.id, a)).body.items[0].status).toBe("pending");
  });

  it("team projects are shared by the team", async () => {
    const { cohort, a, b, create } = await setup();
    const t = (await create({ kind: "project", title: "Hack", published: true })).body.id;
    await put(cohort.id, t, a, link);
    expect((await mine(cohort.id, b)).body.items[0].status).toBe("pending");
  });

  it("a project can be switched to individual, so each person submits their own", async () => {
    const { cohort, a, b, create } = await setup();
    const t = (await create({ kind: "project", title: "Capstone", isFinal: true, mode: "individual", published: true })).body.id;
    await put(cohort.id, t, a, link);
    expect((await mine(cohort.id, b)).body.items[0].status).toBe("not_submitted");
  });

  it("different tasks keep separate submissions", async () => {
    const { cohort, a, create } = await setup();
    const t1 = (await create({ kind: "assignment", title: "One", published: true })).body.id;
    const t2 = (await create({ kind: "assignment", title: "Two", published: true })).body.id;
    await put(cohort.id, t1, a, { summary: "first" });
    await put(cohort.id, t2, a, { summary: "second" });
    const items = (await mine(cohort.id, a)).body.items;
    expect(items.map((i: { status: string }) => i.status)).toEqual(["pending", "pending"]);
  });

  it("an assignment needs an answer or a link; a project needs more", async () => {
    const { cohort, a, create } = await setup();
    const asg = (await create({ kind: "assignment", title: "Essay", published: true })).body.id;
    const prj = (await create({ kind: "project", title: "Hack", published: true })).body.id;
    expect((await put(cohort.id, asg, a, {})).status).toBe(400);
    expect((await put(cohort.id, prj, a, { summary: "only text, no link here" })).status).toBe(400);
  });

  it("locks after the deadline, and nobody outside the cohort can hand in", async () => {
    const { cohort, admin, a, create } = await setup();
    const t = (await create({ kind: "assignment", title: "Essay", published: true })).body.id;
    await request(app).patch(`/api/admin/tasks/${t}`).set(admin.auth).send({ dueAt: new Date(Date.now() - 60_000).toISOString() });
    const late = await put(cohort.id, t, a, { summary: "too late" });
    expect(late.status).toBe(403);
    expect(late.body.error.code).toBe("SUBMISSION_LOCKED");
    const outsider = await studentLogin({ email: "o@example.com" });
    expect((await put(cohort.id, t, outsider, { summary: "x" })).status).toBe(403);
  });

  it("assignments can't be featured in the showcase", async () => {
    const { cohort, admin, a, create } = await setup();
    const t = (await create({ kind: "assignment", title: "Essay", published: true })).body.id;
    const sub = (await put(cohort.id, t, a, { summary: "answer" })).body.submission;
    await request(app).patch(`/api/admin/submissions/${sub.id}`).set(admin.auth).send({ reviewStatus: "approved" });
    const res = await request(app).patch(`/api/admin/submissions/${sub.id}`).set(admin.auth).send({ featured: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOT_A_PROJECT");
  });

  it("the showcase marks final projects", async () => {
    const { cohort, admin, a, create } = await setup();
    const t = (await create({ kind: "project", title: "Capstone", isFinal: true, published: true })).body.id;
    const sub = (await put(cohort.id, t, a, link)).body.submission;
    await request(app).patch(`/api/admin/submissions/${sub.id}`).set(admin.auth).send({ reviewStatus: "approved" });
    await request(app).patch(`/api/admin/submissions/${sub.id}`).set(admin.auth).send({ featured: true }).expect(200);
    expect((await request(app).get("/api/public/showcase")).body.items[0].isFinal).toBe(true);
  });
});

describe("managing tasks", () => {
  it("lists submitted against expected, and who is missing", async () => {
    const { cohort, admin, a, create } = await setup();
    const t = (await create({ kind: "project", title: "Hack", published: true })).body.id;
    await put(cohort.id, t, a, link);
    const list = await request(app).get(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth);
    expect(list.body.items[0]).toMatchObject({ submitted: 1, expected: 1 });

    const asg = (await create({ kind: "assignment", title: "Essay", published: true })).body.id;
    const subs = await request(app).get(`/api/admin/tasks/${asg}/submissions`).set(admin.auth);
    expect(subs.body.missing).toHaveLength(2);
  });

  it("can't change team/individual or delete once work is in, but can unpublish", async () => {
    const { cohort, admin, a, create } = await setup();
    const t = (await create({ kind: "project", title: "Hack", published: true })).body.id;
    await put(cohort.id, t, a, link);
    expect((await request(app).patch(`/api/admin/tasks/${t}`).set(admin.auth).send({ mode: "individual" })).body.error.code).toBe("TASK_HAS_SUBMISSIONS");
    expect((await request(app).delete(`/api/admin/tasks/${t}`).set(admin.auth)).status).toBe(409);
    expect((await request(app).patch(`/api/admin/tasks/${t}`).set(admin.auth).send({ published: false })).status).toBe(200);
  });

  it("an untouched task can be deleted", async () => {
    const { admin, create } = await setup();
    const t = (await create({ kind: "assignment", title: "Oops" })).body.id;
    expect((await request(app).delete(`/api/admin/tasks/${t}`).set(admin.auth)).status).toBe(204);
    expect(await Task.countDocuments()).toBe(0);
  });
});

describe("deadline reminders", () => {
  it("go once, only to people who haven't handed in", async () => {
    const { cohort, a, b, create } = await setup();
    const soon = new Date(Date.now() + 5 * 3_600_000).toISOString();
    const t = (await create({ kind: "assignment", title: "Essay", dueAt: soon, published: true })).body.id;
    await put(cohort.id, t, a, { summary: "done already" });
    expect(await runTaskReminders()).toMatchObject({ tasks: 1, notified: 1 });
    expect(await runTaskReminders()).toMatchObject({ tasks: 0, notified: 0 });
    const titles = async (s: Auth) => (await request(app).get("/api/notifications").set(s.auth)).body.items.map((i: { title: string }) => i.title);
    expect(await titles(b)).toContain("Essay is due in 5 hours");
    expect(await titles(a)).not.toContain("Essay is due in 5 hours");
  });

  it("ignores deadlines that are far off or have passed", async () => {
    const { create } = await setup();
    await create({ kind: "assignment", title: "Later", dueAt: new Date(Date.now() + 72 * 3_600_000).toISOString(), published: true });
    await create({ kind: "assignment", title: "Past", dueAt: new Date(Date.now() - 3_600_000).toISOString(), published: true });
    expect((await runTaskReminders()).tasks).toBe(0);
  });
});
