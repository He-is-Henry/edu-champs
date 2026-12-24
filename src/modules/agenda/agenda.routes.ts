import { Router } from "express";
import { authenticate } from "../../middleware/auth";
import { ClassSession } from "../../models/ClassSession";
import { Cohort } from "../../models/Cohort";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Quiz } from "../../models/Quiz";
import { QuizAttempt } from "../../models/QuizAttempt";
import { Submission } from "../../models/Submission";
import { Task } from "../../models/Task";
import { ownerKeyFor } from "../../utils/owners";

export const agendaRouter = Router();
agendaRouter.use(authenticate);

export type AgendaType = "session" | "quiz" | "project" | "final_project" | "assignment";
interface AgendaItem {
  id: string;
  type: AgendaType;
  title: string;
  /** The date it sits on in the calendar */
  at: Date;
  endsAt?: Date;
  /** "Starts", "Due", "Closes" or "Opens" */
  label: string;
  done: boolean;
  note?: string;
  cohort: { id: string; name: string };
  url: string;
}

const HORIZON_DAYS = 60;

/**
 * Everything coming up for me across my cohorts: live sessions, quiz windows and deadlines for projects and assignments.
 * `undated` is work with no deadline that I haven't finished.
 */
agendaRouter.get("/", async (req, res) => {
  const now = new Date();
  const until = new Date(now.getTime() + HORIZON_DAYS * 86_400_000);
  const enrollments = await Enrollment.find({ user: req.auth!.userId, status: { $nin: INACTIVE_ENROLLMENT } });
  const cohorts = await Cohort.find({ _id: { $in: enrollments.map((e) => e.cohort) }, status: { $ne: "draft" } }, "name");
  const cohortById = new Map(cohorts.map((c) => [c.id as string, c]));
  const enrollmentBy = new Map(enrollments.map((e) => [String(e.cohort), e]));
  const ids = cohorts.map((c) => c._id);

  const [sessions, quizzes, tasks] = await Promise.all([
    ClassSession.find({ cohort: { $in: ids }, endsAt: { $gte: now }, startsAt: { $lte: until } }),
    Quiz.find({ cohort: { $in: ids }, published: true }),
    Task.find({ cohort: { $in: ids }, published: true }),
  ]);
  const [attempts, subs] = await Promise.all([
    QuizAttempt.find({ user: req.auth!.userId, quiz: { $in: quizzes.map((q) => q._id) }, status: "submitted" }, "quiz"),
    Submission.find({ task: { $in: tasks.map((t) => t._id) }, ownerKey: { $in: enrollments.flatMap((e) => [`team:${e.team}`, `user:${e.user}`]) } }),
  ]);
  const quizDone = new Set(attempts.map((a) => String(a.quiz)));
  const subByKey = new Map(subs.map((s) => [`${s.task}:${s.ownerKey}`, s]));

  const items: AgendaItem[] = [];
  const undated: AgendaItem[] = [];
  const ref = (cohortId: unknown) => {
    const c = cohortById.get(String(cohortId))!;
    return { id: c.id as string, name: c.name };
  };

  for (const s of sessions) {
    items.push({ id: s.id, type: "session", title: s.title, at: s.startsAt, endsAt: s.endsAt, label: "Starts", done: false, cohort: ref(s.cohort), url: `/cohorts/${s.cohort}` });
  }

  for (const q of quizzes) {
    const done = quizDone.has(q.id);
    const base = { id: q.id, type: "quiz" as const, title: q.title, done, cohort: ref(q.cohort), url: `/cohorts/${q.cohort}` };
    if (q.closesAt && q.closesAt < now) continue; // closed
    if (q.opensAt && q.opensAt > now) {
      if (q.opensAt <= until) items.push({ ...base, at: q.opensAt, label: "Opens", done: false });
    } else if (q.closesAt) {
      if (q.closesAt <= until) items.push({ ...base, at: q.closesAt, label: "Closes" });
    } else if (!done) {
      undated.push({ ...base, at: q.createdAt, label: "Open" });
    }
  }

  for (const t of tasks) {
    const e = enrollmentBy.get(String(t.cohort))!;
    const sub = subByKey.get(`${t.id}:${ownerKeyFor(e, t.mode)}`);
    const needsChanges = sub?.reviewStatus === "changes_requested";
    const done = !!sub && !needsChanges;
    const type: AgendaType = t.kind === "assignment" ? "assignment" : t.isFinal ? "final_project" : "project";
    const base = { id: t.id, type, title: t.title, done, note: needsChanges ? "Changes requested" : undefined, cohort: ref(t.cohort), url: `/cohorts/${t.cohort}` };
    if (t.dueAt) {
      if (t.dueAt >= now && t.dueAt <= until) items.push({ ...base, at: t.dueAt, label: "Due" });
    } else if (!done) {
      undated.push({ ...base, at: t.createdAt, label: "Open" });
    }
  }

  items.sort((a, b) => a.at.getTime() - b.at.getTime());
  res.json({ items, undated });
});
