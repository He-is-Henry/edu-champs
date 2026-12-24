import { Router } from "express";
import { authenticate } from "../../middleware/auth";
import { Certificate } from "../../models/Certificate";
import { Cohort } from "../../models/Cohort";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Grade } from "../../models/Grade";
import { Submission } from "../../models/Submission";
import { Task } from "../../models/Task";
import { Team } from "../../models/Team";
import { forbidden, notFound } from "../../utils/httpError";
import { GRADE_PARTS, MANUAL_PARTS, isComplete, quizMarks, totalOf } from "../../utils/grading";
import { oid } from "../../utils/misc";
import { ownerKeyFor } from "../../utils/owners";
import { submissionFields } from "./projects.schemas";

/** Mounted at /api/cohorts, next to the main cohort routes. */
export const projectsStudentRouter = Router();
projectsStudentRouter.use(authenticate);

async function memberOf(userId: string, cohortId: string) {
  const enrollment = await Enrollment.findOne({ user: userId, cohort: cohortId, status: { $nin: INACTIVE_ENROLLMENT } });
  if (!enrollment) throw forbidden("You are not enrolled in this cohort");
  return enrollment;
}

async function publishedTask(cohortId: string, taskId: unknown) {
  const task = await Task.findOne({ _id: oid(taskId, "Task"), cohort: cohortId, published: true });
  if (!task) throw notFound("Task not found");
  return task;
}

/** Why this person can't change the submission right now, or null if they can. */
function lockReason(task: { dueAt?: Date | null }, sub: { reviewStatus: string } | null, now = new Date()) {
  if (task.dueAt && now > task.dueAt) return "The deadline has passed.";
  if (sub?.reviewStatus === "approved") return "This was approved, so it is locked.";
  return null;
}

type MyStatus = "not_submitted" | "pending" | "approved" | "changes_requested";

/** Every published task with where I stand on it. */
projectsStudentRouter.get("/:id/tasks", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  const enrollment = await memberOf(req.auth!.userId, cohortId);
  const tasks = await Task.find({ cohort: cohortId, published: true }).sort({ dueAt: 1, createdAt: 1 });
  const subs = await Submission.find({
    task: { $in: tasks.map((t) => t._id) },
    ownerKey: { $in: [`team:${enrollment.team}`, `user:${enrollment.user}`] },
  });
  const bySubKey = new Map(subs.map((s) => [`${s.task}:${s.ownerKey}`, s]));
  res.json({
    items: tasks.map((t) => {
      const sub = bySubKey.get(`${t.id}:${ownerKeyFor(enrollment, t.mode)}`) ?? null;
      const status: MyStatus = sub ? (sub.reviewStatus as MyStatus) : "not_submitted";
      return {
        id: t.id,
        kind: t.kind,
        title: t.title,
        description: t.description ?? "",
        isFinal: t.isFinal,
        mode: t.mode,
        dueAt: t.dueAt ?? null,
        status,
        submissionId: sub?.id ?? null,
        canEdit: !lockReason(t, sub),
      };
    }),
  });
});

projectsStudentRouter.get("/:id/tasks/:tid/submission", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  const enrollment = await memberOf(req.auth!.userId, cohortId);
  const task = await publishedTask(cohortId, req.params.tid);
  const [sub, team] = await Promise.all([
    Submission.findOne({ task: task._id, ownerKey: ownerKeyFor(enrollment, task.mode) }),
    task.mode === "team" && enrollment.team ? Team.findById(enrollment.team) : null,
  ]);
  const locked = lockReason(task, sub);
  res.json({
    task: { id: task.id, kind: task.kind, title: task.title, description: task.description ?? "", isFinal: task.isFinal, mode: task.mode, dueAt: task.dueAt ?? null },
    submission: sub,
    owner: task.mode === "team" && enrollment.team ? "team" : "individual",
    teamName: team?.name ?? null,
    canEdit: !locked,
    lockedReason: locked,
  });
});

/** Create or update my submission for a task. On a team task anyone on the team can do it; the last save wins. */
projectsStudentRouter.put("/:id/tasks/:tid/submission", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  const enrollment = await memberOf(req.auth!.userId, cohortId);
  const task = await publishedTask(cohortId, req.params.tid);
  const body = submissionFields(task.kind).parse(req.body);
  const ownerKey = ownerKeyFor(enrollment, task.mode);
  const existing = await Submission.findOne({ task: task._id, ownerKey });
  const locked = lockReason(task, existing);
  if (locked) throw forbidden(locked, "SUBMISSION_LOCKED");

  const fields = {
    title: body.title || task.title,
    summary: body.summary ?? "",
    repoUrl: body.repoUrl ?? "",
    liveUrl: body.liveUrl ?? "",
    videoUrl: body.videoUrl ?? "",
    slidesUrl: body.slidesUrl ?? "",
  };
  let sub;
  if (existing) {
    existing.set(fields);
    existing.submittedBy = req.auth!.userId as never;
    // Editing after "changes requested" puts it back in the review queue
    if (existing.reviewStatus === "changes_requested") existing.reviewStatus = "pending";
    sub = await existing.save();
  } else {
    const team = task.mode === "team" ? enrollment.team : null;
    try {
      sub = await Submission.create({ ...fields, cohort: cohortId, task: task._id, ownerKey, team, submittedBy: req.auth!.userId });
    } catch (err) {
      // Two teammates saving the first version at once: the other one won, so update theirs
      if ((err as { code?: number }).code !== 11000) throw err;
      sub = await Submission.findOneAndUpdate({ task: task._id, ownerKey }, fields, { returnDocument: "after" });
    }
  }
  res.json({ submission: sub });
});

/** My grade. Hidden until an admin releases grades for the cohort. */
projectsStudentRouter.get("/:id/grades", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  await memberOf(req.auth!.userId, cohortId);
  const cohort = await Cohort.findById(cohortId);
  if (!cohort) throw notFound("Cohort not found");
  if (!cohort.gradesReleased) return res.json({ released: false });
  const [grade, quizzes] = await Promise.all([Grade.findOne({ cohort: cohortId, user: req.auth!.userId }), quizMarks(cohortId)]);
  const quiz = quizzes.get(req.auth!.userId) ?? 0;
  const scores = Object.fromEntries(MANUAL_PARTS.map((k) => [k, grade?.scores?.[k] ?? null]));
  res.json({
    released: true,
    max: GRADE_PARTS,
    scores: { ...scores, quizzes: quiz },
    total: totalOf(grade?.scores, quiz),
    complete: isComplete(grade?.scores),
    comment: grade?.comment ?? null,
  });
});

projectsStudentRouter.get("/:id/certificate", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  await memberOf(req.auth!.userId, cohortId);
  const certificate = await Certificate.findOne({ cohort: cohortId, user: req.auth!.userId, revokedAt: { $exists: false } });
  res.json({ certificate });
});
