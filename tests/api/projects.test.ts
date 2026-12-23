import request from "supertest";
import { describe, expect, it } from "vitest";
import { Team } from "../../src/models/Team";
import {
  adminLogin,
  app,
  enroll,
  makeCohort,
  studentLogin,
  useTestDb,
} from "./helpers";

useTestDb();

const project = {
  title: "Fee Tracker",
  summary: "Tracks school fees for parents.",
  repoUrl: "https://github.com/team/fees",
};
type Auth = { auth: { Authorization: string } };
const put = (cid: string, s: Auth, body: object = project) =>
  request(app).put(`/api/cohorts/${cid}/submission`).set(s.auth).send(body);

async function setup() {
  const cohort = await makeCohort("Edu Champs 5", { idPrefix: "EC5C" });
  const admin = await adminLogin();
  const team = await Team.create({ cohort: cohort.id, name: "Team A" });
  const a = await studentLogin({ name: "Ada Lovelace" });
  const b = await studentLogin({ name: "Bola Ade", email: "bola@example.com" });
  await enroll(a.user.id, cohort.id, { team: team.id, studentId: "EC5C-0001" });
  await enroll(b.user.id, cohort.id, { team: team.id, studentId: "EC5C-0002" });
  return { cohort, admin, team, a, b };
}

describe("project submissions", () => {
  it("a team shares one project: either teammate can create it and update it", async () => {
    const { cohort, a, b } = await setup();
    expect((await put(cohort.id, a)).status).toBe(200);
    const res = await put(cohort.id, b, {
      ...project,
      title: "Fee Tracker v2",
    });
    expect(res.status).toBe(200);
    const mine = await request(app)
      .get(`/api/cohorts/${cohort.id}/submission`)
      .set(a.auth);
    expect(mine.body.submission.title).toBe("Fee Tracker v2");
    expect(mine.body.owner).toBe("team");
    expect(mine.body.teamName).toBe("Team A");
  });

  it("people without a team submit on their own", async () => {
    const cohort = await makeCohort();
    const s = await studentLogin();
    await enroll(s.user.id, cohort.id);
    expect((await put(cohort.id, s)).status).toBe(200);
    expect(
      (
        await request(app)
          .get(`/api/cohorts/${cohort.id}/submission`)
          .set(s.auth)
      ).body.owner,
    ).toBe("individual");
  });

  it("validates links and keeps outsiders out", async () => {
    const { cohort, a } = await setup();
    expect(
      (await put(cohort.id, a, { ...project, repoUrl: "not a link" })).status,
    ).toBe(400);
    const outsider = await studentLogin({ email: "out@example.com" });
    expect((await put(cohort.id, outsider)).status).toBe(403);
  });

  it("closes at the deadline", async () => {
    const { cohort, admin, a } = await setup();
    await put(cohort.id, a);
    const past = new Date(Date.now() - 60_000).toISOString();
    await request(app)
      .put(`/api/admin/cohorts/${cohort.id}/project-settings`)
      .set(admin.auth)
      .send({ submissionsCloseAt: past })
      .expect(200);
    const res = await put(cohort.id, a);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("SUBMISSION_LOCKED");
    const get = await request(app)
      .get(`/api/cohorts/${cohort.id}/submission`)
      .set(a.auth);
    expect(get.body.canEdit).toBe(false);
  });

  it("review: approved locks it, changes requested reopens it and edits return it to pending", async () => {
    const { cohort, admin, a } = await setup();
    const sub = (await put(cohort.id, a)).body.submission;
    const review = (body: object) =>
      request(app)
        .patch(`/api/admin/submissions/${sub.id}`)
        .set(admin.auth)
        .send(body);

    await review({
      reviewStatus: "changes_requested",
      feedback: "Add a README",
    }).expect(200);
    expect((await put(cohort.id, a)).status).toBe(200);
    const again = await request(app)
      .get(`/api/cohorts/${cohort.id}/submission`)
      .set(a.auth);
    expect(again.body.submission.reviewStatus).toBe("pending");

    await review({ reviewStatus: "approved" }).expect(200);
    expect((await put(cohort.id, a)).status).toBe(403);
  });

  it("only approved work can be featured, and it shows publicly with names but no emails", async () => {
    const { cohort, admin, a } = await setup();
    const sub = (await put(cohort.id, a)).body.submission;
    const patch = (body: object) =>
      request(app)
        .patch(`/api/admin/submissions/${sub.id}`)
        .set(admin.auth)
        .send(body);

    expect((await patch({ featured: true })).status).toBe(409);
    await patch({ reviewStatus: "approved" });
    await patch({ featured: true }).expect(200);

    const pub = await request(app).get("/api/public/showcase");
    expect(pub.status).toBe(200);
    expect(pub.body.items).toHaveLength(1);
    expect(pub.body.items[0]).toMatchObject({
      title: "Fee Tracker",
      team: "Team A",
      members: ["Ada Lovelace", "Bola Ade"],
    });
    expect(JSON.stringify(pub.body)).not.toContain("@example.com");

    // Un-approving pulls it from the showcase
    await patch({ reviewStatus: "changes_requested" });
    expect(
      (await request(app).get("/api/public/showcase")).body.items,
    ).toHaveLength(0);
  });

  it("admin list shows teams that haven't submitted", async () => {
    const { cohort, admin } = await setup();
    const res = await request(app)
      .get(`/api/admin/cohorts/${cohort.id}/submissions`)
      .set(admin.auth);
    expect(res.body.items).toHaveLength(0);
    expect(res.body.missing[0]).toMatchObject({
      name: "Team A",
      members: ["Ada Lovelace", "Bola Ade"],
    });
  });

  it("students cannot use the admin routes", async () => {
    const { cohort, a } = await setup();
    expect(
      (
        await request(app)
          .get(`/api/admin/cohorts/${cohort.id}/submissions`)
          .set(a.auth)
      ).status,
    ).toBe(403);
  });
});

describe("grades", () => {
  const grade = (cid: string, admin: Auth, records: object[]) =>
    request(app)
      .put(`/api/admin/cohorts/${cid}/grades`)
      .set(admin.auth)
      .send({ records });

  it("saves parts independently, totals them, and rejects scores over the maximum", async () => {
    const { cohort, admin, a } = await setup();
    expect(
      (
        await grade(cohort.id, admin, [
          { userId: a.user.id, scores: { functionality: 31 } },
        ])
      ).status,
    ).toBe(400);

    await grade(cohort.id, admin, [
      { userId: a.user.id, scores: { functionality: 25, ui: 10 } },
    ]).then((r) => expect(r.status).toBe(200));
    const res = await grade(cohort.id, admin, [
      { userId: a.user.id, scores: { research: 8 }, comment: "Strong work" },
    ]);
    const row = res.body.items.find(
      (i: { user: { id: string } }) => i.user.id === a.user.id,
    );
    expect(row.scores).toMatchObject({
      research: 8,
      functionality: 25,
      ui: 10,
      presentation: null,
    });
    expect(row.total).toBe(43);
    expect(row.complete).toBe(false);
    expect(row.comment).toBe("Strong work");

    // null clears one part and leaves the rest
    const cleared = await grade(cohort.id, admin, [
      { userId: a.user.id, scores: { ui: null } },
    ]);
    expect(
      cleared.body.items.find(
        (i: { user: { id: string } }) => i.user.id === a.user.id,
      ).total,
    ).toBe(33);
  });

  it("won't grade someone who isn't an active member", async () => {
    const { cohort, admin } = await setup();
    const outsider = await studentLogin({ email: "o@example.com" });
    expect(
      (
        await grade(cohort.id, admin, [
          { userId: outsider.user.id, scores: { ui: 5 } },
        ])
      ).status,
    ).toBe(400);
  });

  it("team grading applies the same marks to every member", async () => {
    const { cohort, admin, team, a, b } = await setup();
    const res = await request(app)
      .put(`/api/admin/cohorts/${cohort.id}/teams/${team.id}/grades`)
      .set(admin.auth)
      .send({ scores: { functionality: 27, ui: 12, presentation: 15 } });
    expect(res.status).toBe(200);
    for (const u of [a, b]) {
      const row = res.body.items.find(
        (i: { user: { id: string } }) => i.user.id === u.user.id,
      );
      expect(row.total).toBe(54);
    }
  });

  it("quiz marks come from quiz results, out of 10", async () => {
    const { cohort, admin, a } = await setup();
    const quiz = await request(app)
      .post(`/api/admin/cohorts/${cohort.id}/quizzes`)
      .set(admin.auth)
      .send({
        title: "Week 1 quiz",
        published: true,
        questions: [
          { question: "First question?", options: ["a", "b"], answer: "A" },
          { question: "Second question?", options: ["a", "b"], answer: "B" },
        ],
      });
    expect(quiz.status).toBe(201);
    const start = await request(app)
      .post(`/api/quizzes/${quiz.body.id}/start`)
      .set(a.auth);
    expect(start.status).toBe(200);
    const qs = start.body.questions as { id: string }[];
    await request(app)
      .post(`/api/quizzes/attempts/${start.body.attemptId}/submit`)
      .set(a.auth)
      .send({ answers: { [qs[0].id]: 0, [qs[1].id]: 0 } });
    const rows = (
      await request(app)
        .get(`/api/admin/cohorts/${cohort.id}/grades`)
        .set(admin.auth)
    ).body.items;
    expect(
      rows.find((r: { user: { id: string } }) => r.user.id === a.user.id)
        .quizzes,
    ).toBe(5);
  });

  it("students see grades only after release", async () => {
    const { cohort, admin, a } = await setup();
    await grade(cohort.id, admin, [
      { userId: a.user.id, scores: { research: 9 } },
    ]);
    const hidden = await request(app)
      .get(`/api/cohorts/${cohort.id}/grades`)
      .set(a.auth);
    expect(hidden.body).toEqual({ released: false });

    await request(app)
      .put(`/api/admin/cohorts/${cohort.id}/project-settings`)
      .set(admin.auth)
      .send({ gradesReleased: true })
      .expect(200);
    const shown = await request(app)
      .get(`/api/cohorts/${cohort.id}/grades`)
      .set(a.auth);
    expect(shown.body).toMatchObject({
      released: true,
      total: 9,
      scores: { research: 9, quizzes: 0 },
    });
  });
});

describe("certificates", () => {
  async function graded() {
    const ctx = await setup();
    await request(app)
      .put(`/api/admin/cohorts/${ctx.cohort.id}/grades`)
      .set(ctx.admin.auth)
      .send({
        records: [
          {
            userId: ctx.a.user.id,
            scores: {
              research: 10,
              collaboration: 15,
              functionality: 30,
              ui: 15,
              presentation: 20,
            },
          },
          { userId: ctx.b.user.id, scores: { research: 2 } },
        ],
      });
    return ctx;
  }
  const issue = (cid: string, admin: Auth, body: object = {}) =>
    request(app)
      .post(`/api/admin/cohorts/${cid}/certificates`)
      .set(admin.auth)
      .send(body);

  it("bulk issue goes to everyone at or above the pass mark, once", async () => {
    const { cohort, admin, a, b } = await graded();
    const first = await issue(cohort.id, admin, { minTotal: 50 });
    expect(first.body).toEqual({ issued: 1, skipped: 0 });
    expect((await issue(cohort.id, admin, { minTotal: 50 })).body).toEqual({
      issued: 0,
      skipped: 1,
    });

    const mine = await request(app)
      .get(`/api/cohorts/${cohort.id}/certificate`)
      .set(a.auth);
    expect(mine.body.certificate).toMatchObject({
      name: "Ada Lovelace",
      studentId: "EC5C-0001",
      total: 90,
    });
    expect(mine.body.certificate.code).toMatch(/^EC5C-/);
    expect(
      (
        await request(app)
          .get(`/api/cohorts/${cohort.id}/certificate`)
          .set(b.auth)
      ).body.certificate,
    ).toBeNull();
  });

  it("can be issued to named people regardless of total", async () => {
    const { cohort, admin, b } = await graded();
    expect(
      (await issue(cohort.id, admin, { userIds: [b.user.id] })).body.issued,
    ).toBe(1);
  });

  it("anyone can verify a code without logging in; unknown codes 404", async () => {
    const { cohort, admin, a } = await graded();
    await issue(cohort.id, admin);
    const code = (
      await request(app)
        .get(`/api/cohorts/${cohort.id}/certificate`)
        .set(a.auth)
    ).body.certificate.code as string;
    const ok = await request(app).get(
      `/api/public/certificates/${code.toLowerCase()}`,
    );
    expect(ok.body).toMatchObject({
      valid: true,
      name: "Ada Lovelace",
      cohortName: "Edu Champs 5",
    });
    expect(
      (await request(app).get("/api/public/certificates/NOPE-0000-0000"))
        .status,
    ).toBe(404);
  });

  it("revoking makes it invalid and hides the holder; reissuing restores it", async () => {
    const { cohort, admin, a } = await graded();
    await issue(cohort.id, admin);
    const cert = (
      await request(app)
        .get(`/api/cohorts/${cohort.id}/certificate`)
        .set(a.auth)
    ).body.certificate;

    expect(
      (
        await request(app)
          .post(`/api/admin/certificates/${cert.id}/revoke`)
          .set(admin.auth)
          .send({})
      ).status,
    ).toBe(400);
    await request(app)
      .post(`/api/admin/certificates/${cert.id}/revoke`)
      .set(admin.auth)
      .send({ reason: "Issued in error" })
      .expect(200);

    const pub = await request(app).get(`/api/public/certificates/${cert.code}`);
    expect(pub.body.valid).toBe(false);
    expect(pub.body.name).toBeUndefined();
    expect(
      (
        await request(app)
          .get(`/api/cohorts/${cohort.id}/certificate`)
          .set(a.auth)
      ).body.certificate,
    ).toBeNull();

    expect((await issue(cohort.id, admin)).body.issued).toBe(1);
    expect(
      (await request(app).get(`/api/public/certificates/${cert.code}`)).body
        .valid,
    ).toBe(true);
  });
});
