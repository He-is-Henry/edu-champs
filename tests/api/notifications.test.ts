import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { runQuizReminders, runSessionReminders } from "../../src/jobs/reminders";
import { ClassSession } from "../../src/models/ClassSession";
import { Notification } from "../../src/models/Notification";
import { Quiz } from "../../src/models/Quiz";
import { QuizAttempt } from "../../src/models/QuizAttempt";
import { PushSubscription } from "../../src/models/PushSubscription";
import { User } from "../../src/models/User";
import { notify, setPushSender, type PushTarget } from "../../src/utils/notify";
import { adminLogin, app, enroll, loginAs, makeCohort, studentLogin, useTestDb } from "./helpers";

useTestDb();
afterEach(() => setPushSender(null));

const inbox = (s: { auth: { Authorization: string } }) => request(app).get("/api/notifications").set(s.auth);
const quizBody = { title: "Week 1 quiz", published: true, questions: [{ question: "Pick the first one", options: ["a", "b"], answer: "A" }] };

async function setup() {
  const cohort = await makeCohort();
  const admin = await adminLogin();
  const a = await studentLogin({ name: "Ada" });
  const b = await studentLogin({ name: "Bola", email: "bola@example.com" });
  await enroll(a.user.id, cohort.id);
  await enroll(b.user.id, cohort.id);
  return { cohort, admin, a, b };
}

describe("preferences", () => {
  it("everything is on by default and each category can be switched", async () => {
    const { a } = await setup();
    const first = await request(app).get("/api/notifications/prefs").set(a.auth);
    expect(Object.values(first.body.prefs).every(Boolean)).toBe(true);
    expect(first.body.prefs).toHaveProperty("quizzes");

    const res = await request(app).put("/api/notifications/prefs").set(a.auth).send({ quizzes: false });
    expect(res.body.prefs.quizzes).toBe(false);
    expect(res.body.prefs.sessions).toBe(true);
  });

  it("rejects unknown categories", async () => {
    const { a } = await setup();
    expect((await request(app).put("/api/notifications/prefs").set(a.auth).send({ spam: true })).status).toBe(400);
  });
});

describe("inbox", () => {
  it("lists newest first with an unread count, and marking read is per person", async () => {
    const { a, b } = await setup();
    await notify([a.user.id], { category: "announcements", title: "One" });
    await notify([a.user.id], { category: "announcements", title: "Two" });
    await notify([b.user.id], { category: "announcements", title: "For Bola" });

    const res = await inbox(a);
    expect(res.body.unread).toBe(2);
    expect(res.body.items.map((i: { title: string }) => i.title)).toEqual(["Two", "One"]);

    // Bola cannot mark Ada's as read
    await request(app).post("/api/notifications/read").set(b.auth).send({ ids: [res.body.items[0].id] });
    expect((await inbox(a)).body.unread).toBe(2);

    await request(app).post("/api/notifications/read").set(a.auth).send({ ids: [res.body.items[0].id] }).expect(200);
    expect((await inbox(a)).body.unread).toBe(1);
    await request(app).post("/api/notifications/read").set(a.auth).send({}).expect(200);
    expect((await inbox(a)).body.unread).toBe(0);
  });
});

describe("delivery rules", () => {
  it("the same key is delivered once", async () => {
    const { a } = await setup();
    expect(await notify([a.user.id], { category: "grades", title: "Out", dedupeKey: "k1" })).toBe(1);
    expect(await notify([a.user.id], { category: "grades", title: "Out", dedupeKey: "k1" })).toBe(0);
    expect(await Notification.countDocuments({ user: a.user.id })).toBe(1);
  });

  it("skips people who switched that category off, and suspended accounts", async () => {
    const { a, b } = await setup();
    await request(app).put("/api/notifications/prefs").set(a.auth).send({ quizzes: false });
    await User.updateOne({ _id: b.user.id }, { status: "suspended" });
    expect(await notify([a.user.id, b.user.id], { category: "quizzes", title: "Quiz" })).toBe(0);
    // ...but other categories still reach Ada
    expect(await notify([a.user.id], { category: "grades", title: "Grades" })).toBe(1);
  });

  it("sends a push to each device, and forgets devices the browser dropped", async () => {
    const { a } = await setup();
    const sent: { target: PushTarget; payload: { title: string; url: string } }[] = [];
    setPushSender(async (target, payload) => {
      if (target.endpoint.endsWith("/gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
      sent.push({ target, payload: JSON.parse(payload) });
    });
    for (const path of ["phone", "gone"]) {
      await request(app)
        .post("/api/notifications/push/subscribe")
        .set(a.auth)
        .send({ endpoint: `https://push.example.com/${path}`, keys: { p256dh: "k", auth: "a" } })
        .expect(201);
    }
    await notify([a.user.id], { category: "grades", title: "Grades out", url: "/cohorts/1" });
    expect(sent).toHaveLength(1);
    expect(sent[0].payload).toMatchObject({ title: "Grades out", url: "/cohorts/1" });
    expect(await PushSubscription.countDocuments()).toBe(1);
  });

  it("a device stops getting pushes when its login ends, and gets them again after logging back in", async () => {
    const { a } = await setup();
    const sent: string[] = [];
    setPushSender(async (target) => {
      sent.push(target.endpoint);
    });
    const sub = { endpoint: "https://push.example.com/shared-laptop", keys: { p256dh: "k", auth: "a" } };
    await request(app).post("/api/notifications/push/subscribe").set(a.auth).send(sub).expect(201);
    await notify([a.user.id], { category: "grades", title: "One" });
    expect(sent).toHaveLength(1);

    await request(app).post("/api/auth/logout").set("Cookie", a.cookie).expect(200);
    await notify([a.user.id], { category: "grades", title: "Two" });
    expect(sent).toHaveLength(1); // nothing reaches the logged-out device
    expect(await PushSubscription.countDocuments()).toBe(0);
    expect((await inbox(await loginAs(a.user.email))).body.unread).toBe(2); // the inbox still has both

    const again = await loginAs(a.user.email);
    await request(app).post("/api/notifications/push/subscribe").set(again.auth).send(sub).expect(201);
    await notify([a.user.id], { category: "grades", title: "Three" });
    expect(sent).toHaveLength(2);
  });

  it("a push failure never breaks the notification itself", async () => {
    const { a } = await setup();
    setPushSender(async () => {
      throw new Error("network down");
    });
    await request(app).post("/api/notifications/push/subscribe").set(a.auth).send({ endpoint: "https://push.example.com/x", keys: { p256dh: "k", auth: "a" } });
    expect(await notify([a.user.id], { category: "grades", title: "Grades" })).toBe(1);
    expect((await inbox(a)).body.unread).toBe(1);
  });

  it("subscribing again from the same browser moves it to whoever is logged in", async () => {
    const { a, b } = await setup();
    const body = { endpoint: "https://push.example.com/shared", keys: { p256dh: "k", auth: "a" } };
    await request(app).post("/api/notifications/push/subscribe").set(a.auth).send(body);
    await request(app).post("/api/notifications/push/subscribe").set(b.auth).send(body);
    const subs = await PushSubscription.find();
    expect(subs).toHaveLength(1);
    expect(String(subs[0].user)).toBe(b.user.id);
  });

  it("the test button works even when announcements are off", async () => {
    const { a } = await setup();
    await request(app).put("/api/notifications/prefs").set(a.auth).send({ announcements: false });
    await request(app).post("/api/notifications/test").set(a.auth).expect(200);
    expect((await inbox(a)).body.unread).toBe(1);
  });
});

describe("what triggers a notification", () => {
  it("publishing a quiz tells the cohort once, however often it is toggled", async () => {
    const { cohort, admin, a } = await setup();
    const quiz = await request(app).post(`/api/admin/cohorts/${cohort.id}/quizzes`).set(admin.auth).send({ ...quizBody, published: false });
    expect((await inbox(a)).body.unread).toBe(0);
    for (const published of [true, false, true]) {
      await request(app).patch(`/api/admin/quizzes/${quiz.body.id}`).set(admin.auth).send({ published }).expect(200);
    }
    const res = await inbox(a);
    expect(res.body.unread).toBe(1);
    expect(res.body.items[0].title).toBe("New quiz: Week 1 quiz");
  });

  it("releasing grades tells everyone, once", async () => {
    const { cohort, admin, a, b } = await setup();
    const release = (v: boolean) => request(app).put(`/api/admin/cohorts/${cohort.id}/project-settings`).set(admin.auth).send({ gradesReleased: v });
    await release(true);
    await release(false);
    await release(true);
    expect((await inbox(a)).body.unread).toBe(1);
    expect((await inbox(b)).body.unread).toBe(1);
  });

  it("reviewing a project tells the person who submitted it", async () => {
    const { cohort, admin, a, b } = await setup();
    const task = await request(app).post(`/api/admin/cohorts/${cohort.id}/tasks`).set(admin.auth).send({ kind: "project", title: "Hackathon", published: true });
    const sub = await request(app)
      .put(`/api/cohorts/${cohort.id}/tasks/${task.body.id}/submission`)
      .set(a.auth)
      .send({ title: "Fee Tracker", summary: "Tracks school fees for parents.", repoUrl: "https://github.com/x/y" });
    await request(app).patch(`/api/admin/submissions/${sub.body.submission.id}`).set(admin.auth).send({ reviewStatus: "changes_requested", feedback: "Add a README" });
    const res = await inbox(a);
    expect(res.body.items[0]).toMatchObject({ category: "projects", body: "Add a README" });
    // b only has the "new task" notice from publishing, never the review
    const other = (await inbox(b)).body.items as { category: string }[];
    expect(other.filter((n) => n.category === "projects")).toHaveLength(0);
  });

  it("issuing a certificate tells its holder, with a link to it", async () => {
    const { cohort, admin, a } = await setup();
    await request(app).post(`/api/admin/cohorts/${cohort.id}/certificates`).set(admin.auth).send({ userIds: [a.user.id] }).expect(201);
    const first = (await inbox(a)).body.items[0];
    expect(first).toMatchObject({ category: "certificates" });
    expect(first.url).toMatch(/^\/certificates\/[A-Z0-9]+-/);
  });

  it("an admin announcement reaches members who haven't switched it off", async () => {
    const { cohort, admin, a, b } = await setup();
    await request(app).put("/api/notifications/prefs").set(b.auth).send({ announcements: false });
    const res = await request(app).post(`/api/admin/cohorts/${cohort.id}/announce`).set(admin.auth).send({ title: "Class moved", body: "Now at 5pm" });
    expect(res.body).toEqual({ sent: 1, members: 2 });
    expect((await inbox(a)).body.items[0].title).toBe("Class moved");
    expect((await request(app).post(`/api/admin/cohorts/${cohort.id}/announce`).set(a.auth).send({ title: "Nope" })).status).toBe(403);
  });
});

describe("admin and schedule notifications", () => {
  it("a new application tells every admin, and nobody else", async () => {
    const cohort = await makeCohort("Open", { applications: { open: true } });
    const admin = await adminLogin();
    const s = await studentLogin({ name: "Ada" });
    await request(app)
      .post(`/api/public/cohorts/${cohort.slug}/apply`)
      .set(s.auth)
      .send({ level: "beginner", motivation: "I want to take part and learn with a team over the holidays." })
      .expect(201);
    const n = (await inbox(admin)).body.items[0];
    expect(n).toMatchObject({ category: "newApplications", title: "New application: Ada" });
    expect(n.url).toBe(`/admin/cohorts/${cohort.id}`);
    expect((await inbox(s)).body.unread).toBe(0);
  });

  it("admins can switch new-application alerts off", async () => {
    const cohort = await makeCohort("Open", { applications: { open: true } });
    const admin = await adminLogin();
    await request(app).put("/api/notifications/prefs").set(admin.auth).send({ newApplications: false }).expect(200);
    const s = await studentLogin({ name: "Ada" });
    await request(app).post(`/api/public/cohorts/${cohort.slug}/apply`).set(s.auth).send({ level: "beginner", motivation: "I want to take part and learn with a team over the holidays." }).expect(201);
    expect((await inbox(admin)).body.unread).toBe(0);
  });

  it("a new session, and a moved one, are announced to the cohort", async () => {
    const { cohort, admin, a } = await setup();
    const start = new Date(Date.now() + 3 * 86_400_000);
    const end = new Date(start.getTime() + 3_600_000);
    const created = await request(app)
      .post(`/api/admin/cohorts/${cohort.id}/sessions`)
      .set(admin.auth)
      .send({ title: "Sprint review", kind: "live", startsAt: start.toISOString(), endsAt: end.toISOString() })
      .expect(201);
    expect((await inbox(a)).body.items[0]).toMatchObject({ category: "schedule", title: "New session: Sprint review" });

    const later = new Date(start.getTime() + 86_400_000);
    await request(app)
      .patch(`/api/admin/class-sessions/${created.body.id}`)
      .set(admin.auth)
      .send({ startsAt: later.toISOString(), endsAt: new Date(later.getTime() + 3_600_000).toISOString() })
      .expect(200);
    expect((await inbox(a)).body.items[0].title).toBe("Session moved: Sprint review");

    // Changing only the title is not a move
    await request(app).patch(`/api/admin/class-sessions/${created.body.id}`).set(admin.auth).send({ notes: "Bring questions" }).expect(200);
    expect((await inbox(a)).body.unread).toBe(2);
  });

  it("moving a session re-arms its starting-soon reminder", async () => {
    const { cohort, admin } = await setup();
    const s = await ClassSession.create({ cohort: cohort.id, title: "Live", startsAt: new Date(Date.now() + 10 * 60_000), endsAt: new Date(Date.now() + 70 * 60_000) });
    await runSessionReminders();
    expect((await ClassSession.findById(s.id))!.reminderSentAt).toBeTruthy();
    const later = new Date(Date.now() + 5 * 3_600_000);
    await request(app)
      .patch(`/api/admin/class-sessions/${s.id}`)
      .set(admin.auth)
      .send({ startsAt: later.toISOString(), endsAt: new Date(later.getTime() + 3_600_000).toISOString() })
      .expect(200);
    expect((await ClassSession.findById(s.id))!.reminderSentAt).toBeFalsy();
  });
});

describe("quiz closing reminders", () => {
  const quiz = (cohort: string, hours: number, extra = {}) =>
    Quiz.create({
      cohort,
      title: "Week 1 quiz",
      published: true,
      closesAt: new Date(Date.now() + hours * 3_600_000),
      questions: [{ id: "q1", question: "Pick the first one", options: ["a", "b"], answerIndex: 0 }],
      ...extra,
    });

  it("goes to people who haven't taken it, once, only when it closes within a day", async () => {
    const { cohort, a, b } = await setup();
    const q = await quiz(cohort.id, 5);
    await quiz(cohort.id, 72);
    await quiz(cohort.id, 5, { published: false });
    await QuizAttempt.create({ quiz: q.id, user: a.user.id, attemptNo: 1, status: "submitted", submittedAt: new Date(), score: 1, total: 1 });

    expect(await runQuizReminders()).toMatchObject({ quizzes: 1, notified: 1 });
    expect(await runQuizReminders()).toMatchObject({ quizzes: 0, notified: 0 });
    expect((await inbox(a)).body.unread).toBe(0);
    expect((await inbox(b)).body.items[0]).toMatchObject({ category: "quizClosing", title: "Week 1 quiz closes in 5 hours" });
  });

  it("a changed closing time earns a new reminder", async () => {
    const { cohort, admin, b } = await setup();
    const q = await quiz(cohort.id, 5);
    await runQuizReminders();
    const later = new Date(Date.now() + 10 * 3_600_000).toISOString();
    await request(app).patch(`/api/admin/quizzes/${q.id}`).set(admin.auth).send({ closesAt: later }).expect(200);
    expect(await runQuizReminders()).toMatchObject({ quizzes: 1, notified: 2 }); // Ada and Bola both still haven't taken it
    expect((await inbox(b)).body.unread).toBe(2);
  });

  it("respects the quiz-closing switch", async () => {
    const { cohort, a, b } = await setup();
    await request(app).put("/api/notifications/prefs").set(b.auth).send({ quizClosing: false });
    await quiz(cohort.id, 5);
    expect(await runQuizReminders()).toMatchObject({ notified: 1 });
    expect((await inbox(a)).body.unread).toBe(1);
    expect((await inbox(b)).body.unread).toBe(0);
  });
});

describe("session reminders", () => {
  const session = (cohort: string, minutes: number, extra = {}) =>
    ClassSession.create({ cohort, title: "Live class", startsAt: new Date(Date.now() + minutes * 60_000), endsAt: new Date(Date.now() + (minutes + 60) * 60_000), ...extra });

  it("goes out once for a session starting soon, not for later ones, and not twice", async () => {
    const { cohort, a } = await setup();
    await session(cohort.id, 10);
    await session(cohort.id, 180);
    expect(await runSessionReminders()).toMatchObject({ sessions: 1, notified: 2 });
    expect(await runSessionReminders()).toMatchObject({ sessions: 0, notified: 0 });
    const n = (await inbox(a)).body.items[0];
    expect(n.category).toBe("sessions");
    expect(n.title).toMatch(/^Live class starts in \d+ min$/);
  });

  it("concurrent runs don't double-notify", async () => {
    const { cohort, a } = await setup();
    await session(cohort.id, 5);
    await Promise.all([runSessionReminders(), runSessionReminders()]);
    expect((await inbox(a)).body.unread).toBe(1);
  });

  it("skips a session that has already started", async () => {
    const { cohort } = await setup();
    await session(cohort.id, -5);
    expect((await runSessionReminders()).sessions).toBe(0);
  });

  it("the outside-scheduler endpoint is off unless a secret is configured", async () => {
    expect((await request(app).post("/api/jobs/reminders")).status).toBe(403);
    expect((await request(app).post("/api/jobs/reminders").set("x-cron-secret", "guess")).status).toBe(403);
  });
});
