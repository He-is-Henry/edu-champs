import request from "supertest";
import { describe, expect, it } from "vitest";
import { Quiz } from "../../src/models/Quiz";
import { QuizAttempt } from "../../src/models/QuizAttempt";
import { adminLogin, app, enroll, makeCohort, studentLogin, useTestDb } from "./helpers";

useTestDb();

const questions = [
  { question: "2 + 2 = ?", options: ["3", "4", "5"], answer: "B", explanation: "Basic addition" },
  { question: "Capital of Nigeria?", options: ["Lagos", "Abuja", "Kano", "Ibadan"], answer: "b" },
  { question: "Which is a JS framework?", options: ["Django", "React"], answer: "B" },
];

async function setup(settings: Record<string, unknown> = {}) {
  const cohort = await makeCohort();
  const admin = await adminLogin();
  const s = await studentLogin();
  await enroll(s.user.id, cohort.id);
  const res = await request(app)
    .post(`/api/admin/cohorts/${cohort.id}/quizzes`)
    .set(admin.auth)
    .send({ title: "Week 1", questions, published: true, ...settings });
  expect(res.status).toBe(201);
  return { cohort, admin, s, quiz: res.body };
}
const start = (qid: string, auth: { Authorization: string }) => request(app).post(`/api/quizzes/${qid}/start`).set(auth);
const submit = (aid: string, auth: { Authorization: string }, answers: Record<string, number>) =>
  request(app).post(`/api/quizzes/attempts/${aid}/submit`).set(auth).send({ answers });

describe("importing quiz JSON", () => {
  const parse = (admin: { auth: { Authorization: string } }, json: string) =>
    request(app).post("/api/admin/quizzes/parse").set(admin.auth).send({ json });

  it("accepts valid JSON, including an AI-style code fence, and normalises it", async () => {
    const admin = await adminLogin();
    const json = "```json\n" + JSON.stringify({ title: "T1", questions }) + "\n```";
    const res = await parse(admin, json);
    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(3);
  });

  it("accepts a bare array of questions", async () => {
    const admin = await adminLogin();
    const res = await parse(admin, JSON.stringify(questions));
    expect(res.status).toBe(200);
    expect(res.body.title).toBe("Untitled quiz");
  });

  it("reports broken JSON clearly", async () => {
    const admin = await adminLogin();
    const res = await parse(admin, "{ not json");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_JSON");
  });

  it("points at each bad question", async () => {
    const admin = await adminLogin();
    const bad = { title: "T", questions: [questions[0], { question: "Only one option", options: ["x"], answer: "A" }, { question: "Bad letter", options: ["a", "b"], answer: "D" }] };
    const res = await parse(admin, JSON.stringify(bad));
    expect(res.status).toBe(400);
    const paths = res.body.error.issues.map((i: { path: string }) => i.path);
    expect(paths).toContain("questions.1.options");
    expect(paths).toContain("questions.2.answer");
  });

  it("is admin-only", async () => {
    const s = await studentLogin();
    expect((await request(app).post("/api/admin/quizzes/parse").set(s.auth).send({ json: "[]" })).status).toBe(403);
  });
});

describe("taking a quiz", () => {
  it("never sends correct answers to students before they submit", async () => {
    const { quiz, s } = await setup();
    const list = await request(app).get(`/api/quizzes?cohort=${quiz.cohort}`).set(s.auth);
    expect(list.body.items).toHaveLength(1);
    const res = await start(quiz.id, s.auth);
    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(3);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain("answerIndex");
    expect(text).not.toContain("Basic addition");
    expect(res.body.deadline).toBeNull();
  });

  it("grades on the server and shows the review", async () => {
    const { quiz, s } = await setup();
    const started = await start(quiz.id, s.auth);
    const [q1, q2, q3] = started.body.questions as { id: string }[];
    const res = await submit(started.body.attemptId, s.auth, { [q1.id]: 1, [q2.id]: 0, [q3.id]: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ score: 2, total: 3, answersVisible: true, timedOut: false });
    expect(res.body.review[0]).toMatchObject({ yourAnswer: 1, correctIndex: 1, explanation: "Basic addition" });
    expect(res.body.review[1]).toMatchObject({ yourAnswer: 0, correctIndex: 1 });
  });

  it("ignores made-up question ids and out-of-range options", async () => {
    const { quiz, s } = await setup();
    const started = await start(quiz.id, s.auth);
    const q1 = started.body.questions[0];
    const res = await submit(started.body.attemptId, s.auth, { [q1.id]: 9, nope: 1 });
    expect(res.body.score).toBe(0);
  });

  it("submitting twice returns the first result", async () => {
    const { quiz, s } = await setup();
    const started = await start(quiz.id, s.auth);
    const q1 = started.body.questions[0];
    const first = await submit(started.body.attemptId, s.auth, { [q1.id]: 1 });
    const second = await submit(started.body.attemptId, s.auth, { [q1.id]: 0 });
    expect(second.body.score).toBe(first.body.score);
  });

  it("limits attempts, and resumes an unfinished one instead of using up another", async () => {
    const { quiz, s } = await setup({ attemptsAllowed: 2 });
    const a = await start(quiz.id, s.auth);
    const again = await start(quiz.id, s.auth);
    expect(again.body.attemptId).toBe(a.body.attemptId);
    await submit(a.body.attemptId, s.auth, {});
    const b = await start(quiz.id, s.auth);
    expect(b.status).toBe(200);
    await submit(b.body.attemptId, s.auth, {});
    const c = await start(quiz.id, s.auth);
    expect(c.status).toBe(403);
    expect(c.body.error.code).toBe("NO_ATTEMPTS_LEFT");
  });

  it("saves progress and returns it when resuming", async () => {
    const { quiz, s } = await setup();
    const a = await start(quiz.id, s.auth);
    const q1 = a.body.questions[0];
    await request(app).put(`/api/quizzes/attempts/${a.body.attemptId}/answers`).set(s.auth).send({ answers: { [q1.id]: 2 } });
    const resumed = await start(quiz.id, s.auth);
    expect(resumed.body.answers[q1.id]).toBe(2);
  });

  it("respects the open and close times", async () => {
    const future = await setup({ opensAt: new Date(Date.now() + 3_600_000).toISOString() });
    const early = await start(future.quiz.id, future.s.auth);
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe("QUIZ_NOT_OPEN");
    const past = await setup({ opensAt: new Date(Date.now() - 7_200_000).toISOString(), closesAt: new Date(Date.now() - 3_600_000).toISOString() });
    expect((await start(past.quiz.id, past.s.auth)).body.error.code).toBe("QUIZ_CLOSED");
  });

  it("flags an attempt submitted after the time limit", async () => {
    const { quiz, s } = await setup({ timeLimitMinutes: 5 });
    const a = await start(quiz.id, s.auth);
    expect(a.body.deadline).not.toBeNull();
    await QuizAttempt.updateOne({ _id: a.body.attemptId }, { startedAt: new Date(Date.now() - 10 * 60_000) });
    const res = await submit(a.body.attemptId, s.auth, {});
    expect(res.body.timedOut).toBe(true);
  });

  it("hides answers until the quiz closes when set to after_close", async () => {
    const { quiz, s } = await setup({ showAnswers: "after_close", closesAt: new Date(Date.now() + 3_600_000).toISOString() });
    const a = await start(quiz.id, s.auth);
    const res = await submit(a.body.attemptId, s.auth, {});
    expect(res.body.answersVisible).toBe(false);
    expect(res.body.review).toBeNull();
    expect(res.body.answersVisibleAt).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain("correctIndex");
  });

  it("never shows answers when set to never", async () => {
    const { quiz, s } = await setup({ showAnswers: "never" });
    const a = await start(quiz.id, s.auth);
    expect((await submit(a.body.attemptId, s.auth, {})).body.review).toBeNull();
  });

  it("keeps drafts, other cohorts and removed members out", async () => {
    const { quiz, s, cohort, admin } = await setup();
    await Quiz.updateOne({ _id: quiz.id }, { published: false });
    expect((await start(quiz.id, s.auth)).status).toBe(404);
    await Quiz.updateOne({ _id: quiz.id }, { published: true });
    const outsider = await studentLogin();
    expect((await start(quiz.id, outsider.auth)).status).toBe(403);
    expect((await request(app).get(`/api/quizzes?cohort=${cohort.id}`).set(outsider.auth)).status).toBe(403);
    await request(app).post(`/api/admin/cohorts/${cohort.id}/members/${s.user.id}/remove`).set(admin.auth).send({ reason: "Testing" });
    expect((await start(quiz.id, s.auth)).status).toBe(403);
  });

  it("does not let one student read another's attempt", async () => {
    const { quiz, s, cohort } = await setup();
    const other = await studentLogin();
    await enroll(other.user.id, cohort.id);
    const a = await start(quiz.id, s.auth);
    await submit(a.body.attemptId, s.auth, {});
    expect((await request(app).get(`/api/quizzes/attempts/${a.body.attemptId}`).set(other.auth)).status).toBe(404);
    expect((await request(app).get(`/api/quizzes/attempts/${a.body.attemptId}`).set(s.auth)).status).toBe(200);
  });
});

describe("managing quizzes", () => {
  it("requires at least one question and sane settings", async () => {
    const cohort = await makeCohort();
    const admin = await adminLogin();
    const post = (body: object) => request(app).post(`/api/admin/cohorts/${cohort.id}/quizzes`).set(admin.auth).send(body);
    expect((await post({ title: "Empty", questions: [] })).status).toBe(400);
    expect((await post({ title: "Bad window", questions, opensAt: "2026-12-30T10:00:00Z", closesAt: "2026-12-29T10:00:00Z" })).status).toBe(400);
  });

  it("lists quizzes with attempt counts and an admin view with answer letters", async () => {
    const { quiz, s, cohort, admin } = await setup();
    const a = await start(quiz.id, s.auth);
    await submit(a.body.attemptId, s.auth, {});
    const list = await request(app).get(`/api/admin/cohorts/${cohort.id}/quizzes`).set(admin.auth);
    expect(list.body.items[0]).toMatchObject({ title: "Week 1", questions: 3, attempts: 1, students: 1 });
    const one = await request(app).get(`/api/admin/quizzes/${quiz.id}`).set(admin.auth);
    expect(one.body.questions[0].answer).toBe("B");
    expect(one.body.attempts).toBe(1);
  });

  it("edits questions until someone has taken it, then only settings", async () => {
    const { quiz, s, admin } = await setup();
    const edit = await request(app).patch(`/api/admin/quizzes/${quiz.id}`).set(admin.auth).send({ questions: [questions[0]] });
    expect(edit.status).toBe(200);
    expect(edit.body.questions).toHaveLength(1);

    const a = await start(quiz.id, s.auth);
    await submit(a.body.attemptId, s.auth, {});
    const locked = await request(app).patch(`/api/admin/quizzes/${quiz.id}`).set(admin.auth).send({ questions });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe("QUIZ_HAS_ATTEMPTS");
    const settings = await request(app).patch(`/api/admin/quizzes/${quiz.id}`).set(admin.auth).send({ published: false, timeLimitMinutes: 20, attemptsAllowed: 3 });
    expect(settings.body).toMatchObject({ published: false, timeLimitMinutes: 20, attemptsAllowed: 3 });
    const cleared = await request(app).patch(`/api/admin/quizzes/${quiz.id}`).set(admin.auth).send({ timeLimitMinutes: null });
    expect(cleared.body.timeLimitMinutes).toBeUndefined();
    expect((await request(app).delete(`/api/admin/quizzes/${quiz.id}`).set(admin.auth)).status).toBe(409);
  });

  it("deletes a quiz nobody has taken", async () => {
    const { quiz, admin } = await setup();
    expect((await request(app).delete(`/api/admin/quizzes/${quiz.id}`).set(admin.auth)).status).toBe(200);
    expect(await Quiz.countDocuments()).toBe(0);
  });

  it("shows results for every member, including those who haven't started", async () => {
    const { quiz, s, cohort, admin } = await setup();
    const idle = await studentLogin();
    await enroll(idle.user.id, cohort.id);
    const a = await start(quiz.id, s.auth);
    const q = a.body.questions as { id: string }[];
    await submit(a.body.attemptId, s.auth, { [q[0].id]: 1, [q[1].id]: 1, [q[2].id]: 1 });
    const res = await request(app).get(`/api/admin/quizzes/${quiz.id}/results`).set(admin.auth);
    expect(res.body.summary).toMatchObject({ students: 2, taken: 1, averageScore: 3 });
    const mine = res.body.items.find((i: { user: { id: string } }) => i.user.id === s.user.id);
    expect(mine).toMatchObject({ attempts: 1, bestScore: 3, total: 3 });
    const none = res.body.items.find((i: { user: { id: string } }) => i.user.id === idle.user.id);
    expect(none).toMatchObject({ attempts: 0, bestScore: null });
  });
});
