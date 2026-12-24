import { cohortMemberIds, notify } from "../../utils/notify";
import { Router } from "express";
import { Types } from "mongoose";
import { Certificate } from "../../models/Certificate";
import { Cohort } from "../../models/Cohort";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Grade } from "../../models/Grade";
import { Submission } from "../../models/Submission";
import { Task } from "../../models/Task";
import { Team } from "../../models/Team";
import { User } from "../../models/User";
import { badRequest, conflict, notFound } from "../../utils/httpError";
import { certificateCode } from "../../utils/certificateCode";
import { GRADE_PARTS, MANUAL_PARTS, isComplete, quizMarks, totalOf } from "../../utils/grading";
import { oid } from "../../utils/misc";
import { membersWithOwnerKey, ownerKeyFor } from "../../utils/owners";
import { gradesSchema, issueSchema, projectSettingsSchema, reviewSchema, revokeSchema, scoresSchema, taskSchema, taskUpdateSchema, teamGradesSchema } from "./projects.schemas";

// Mounted inside the admin router, so every route here already requires an admin.
export const adminProjectsRouter = Router();

async function loadCohort(id: unknown) {
  const cohort = await Cohort.findById(oid(id, "Cohort"));
  if (!cohort) throw notFound("Cohort not found");
  return cohort;
}

adminProjectsRouter.put("/cohorts/:id/project-settings", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  const body = projectSettingsSchema.parse(req.body);
  const releasing = body.gradesReleased === true && !cohort.gradesReleased;
  if (body.gradesReleased !== undefined) cohort.gradesReleased = body.gradesReleased;
  await cohort.save();
  if (releasing) {
    await notify(await cohortMemberIds(cohort.id), {
      category: "grades",
      title: "Your grades are out",
      body: `Your grade for ${cohort.name} is ready to view.`,
      url: `/cohorts/${cohort.id}`,
      dedupeKey: `grades:${cohort.id}`,
    });
  }
  res.json({ gradesReleased: cohort.gradesReleased });
});

// ------------------------------------------------------------------ tasks

async function loadTask(id: unknown) {
  const task = await Task.findById(oid(id, "Task"));
  if (!task) throw notFound("Task not found");
  return task;
}

/** Told once, the first time a task goes live. */
const announceTask = async (task: InstanceType<typeof Task>) =>
  notify(await cohortMemberIds(task.cohort), {
    category: "tasks",
    title: `New ${task.isFinal ? "final project" : task.kind}: ${task.title}`,
    body: task.dueAt ? "Open the cohort page to see the details and deadline." : "Open the cohort page to see the details.",
    url: `/cohorts/${task.cohort}`,
    dedupeKey: `task:${task.id}`,
  });

adminProjectsRouter.get("/cohorts/:id/tasks", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  const tasks = await Task.find({ cohort: cohort._id }).sort({ createdAt: 1 });
  const counts = await Submission.aggregate([{ $match: { cohort: cohort._id } }, { $group: { _id: "$task", n: { $sum: 1 } } }]);
  const submitted = new Map(counts.map((c) => [String(c._id), c.n as number]));
  const expected = {
    team: new Set((await membersWithOwnerKey(cohort._id, "team")).map((m) => m.ownerKey)).size,
    individual: new Set((await membersWithOwnerKey(cohort._id, "individual")).map((m) => m.ownerKey)).size,
  };
  res.json({ items: tasks.map((t) => ({ ...t.toJSON(), submitted: submitted.get(t.id) ?? 0, expected: expected[t.mode] })) });
});

adminProjectsRouter.post("/cohorts/:id/tasks", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  const body = taskSchema.parse(req.body);
  const task = await Task.create({ ...body, dueAt: body.dueAt ?? undefined, cohort: cohort._id, createdBy: req.auth!.userId });
  if (task.published) await announceTask(task);
  res.status(201).json(task);
});

adminProjectsRouter.get("/tasks/:tid", async (req, res) => {
  res.json(await loadTask(req.params.tid));
});

adminProjectsRouter.patch("/tasks/:tid", async (req, res) => {
  const task = await loadTask(req.params.tid);
  const body = taskUpdateSchema.parse(req.body);
  const wasPublished = task.published;
  const hasSubs = await Submission.exists({ task: task._id });
  // Changing who a task belongs to after work came in would orphan that work
  if (body.mode && body.mode !== task.mode && hasSubs) throw conflict("Work has already been submitted, so team/individual can't change.", "TASK_HAS_SUBMISSIONS");
  if (task.kind === "assignment" && body.mode === "team") throw badRequest("Assignments are always individual", "VALIDATION_ERROR");
  if (body.isFinal && task.kind !== "project") throw badRequest("Only projects can be final projects", "VALIDATION_ERROR");
  task.set({ ...body, dueAt: body.dueAt === null ? undefined : (body.dueAt ?? task.dueAt) });
  if (body.dueAt !== undefined) task.reminderSentAt = undefined; // a new deadline deserves a new reminder
  await task.save();
  if (task.published && !wasPublished) await announceTask(task);
  res.json(task);
});

adminProjectsRouter.delete("/tasks/:tid", async (req, res) => {
  const task = await loadTask(req.params.tid);
  if (await Submission.exists({ task: task._id })) throw conflict("Work has been submitted. Unpublish it instead of deleting it.", "TASK_HAS_SUBMISSIONS");
  await task.deleteOne();
  res.status(204).end();
});

/** Everything handed in for one task, plus who hasn't yet. */
adminProjectsRouter.get("/tasks/:tid/submissions", async (req, res) => {
  const task = await loadTask(req.params.tid);
  const [subs, teams, enrollments] = await Promise.all([
    Submission.find({ task: task._id }).sort({ createdAt: 1 }),
    Team.find({ cohort: task.cohort }),
    Enrollment.find({ cohort: task.cohort, status: { $nin: INACTIVE_ENROLLMENT } }).populate<{ user: InstanceType<typeof User> }>("user", "name"),
  ]);
  const teamName = new Map(teams.map((t) => [t.id as string, t.name]));
  const ownerOf = (e: (typeof enrollments)[number]) => ownerKeyFor({ team: e.team, user: e.user.id }, task.mode);
  const membersOf = (key: string) => enrollments.filter((e) => ownerOf(e) === key).map((e) => e.user.name);

  const items = subs.map((s) => ({ ...s.toJSON(), teamName: s.team ? (teamName.get(String(s.team)) ?? null) : null, members: membersOf(s.ownerKey) }));
  const have = new Set(subs.map((s) => s.ownerKey));
  const owners = [...new Set(enrollments.map(ownerOf))].filter((k) => !have.has(k));
  const missing = owners.map((k) => ({ name: k.startsWith("team:") ? (teamName.get(k.slice(5)) ?? null) : null, members: membersOf(k) }));
  res.json({ task, items, missing });
});

adminProjectsRouter.patch("/submissions/:sid", async (req, res) => {
  const sub = await Submission.findById(oid(req.params.sid, "Submission"));
  if (!sub) throw notFound("Submission not found");
  const body = reviewSchema.parse(req.body);
  const before = sub.reviewStatus;
  if (body.reviewStatus) {
    sub.reviewStatus = body.reviewStatus;
    sub.reviewedBy = new Types.ObjectId(req.auth!.userId);
    sub.reviewedAt = new Date();
    if (body.reviewStatus !== "approved") sub.featured = false;
  }
  if (body.feedback !== undefined) sub.feedback = body.feedback;
  if (body.featured !== undefined) {
    if (body.featured && (await Task.exists({ _id: sub.task, kind: "assignment" }))) throw conflict("Only projects can be featured in the showcase.", "NOT_A_PROJECT");
    if (body.featured && sub.reviewStatus !== "approved") throw conflict("Approve the project before featuring it.", "NOT_APPROVED");
    sub.featured = body.featured;
  }
  const statusChanged = !!body.reviewStatus && body.reviewStatus !== "pending" && body.reviewStatus !== before;
  await sub.save();
  if (statusChanged) {
    const approved = sub.reviewStatus === "approved";
    const team = await Enrollment.find(
      sub.team
        ? { cohort: sub.cohort, team: sub.team, status: { $nin: INACTIVE_ENROLLMENT } }
        : { cohort: sub.cohort, user: sub.submittedBy, status: { $nin: INACTIVE_ENROLLMENT } },
      "user",
    );
    await notify(team.map((e) => String(e.user)), {
      category: "projects",
      title: approved ? `"${sub.title}" was approved` : `Changes requested on "${sub.title}"`,
      body: sub.feedback || (approved ? "Well done." : "Open the project to see what to change."),
      url: `/cohorts/${sub.cohort}`,
      // A new key each time the status flips, so a later re-review is still announced
      dedupeKey: `submission:${sub.id}:${sub.reviewStatus}:${sub.reviewedAt?.getTime()}`,
    });
  }
  res.json({ submission: sub });
});

// ------------------------------------------------------------------ grades

async function gradeRows(cohortId: string) {
  const [enrollments, grades, quizzes, certs, teams] = await Promise.all([
    Enrollment.find({ cohort: cohortId, status: { $nin: INACTIVE_ENROLLMENT } }).populate<{ user: InstanceType<typeof User> }>("user", "name email"),
    Grade.find({ cohort: cohortId }),
    quizMarks(cohortId),
    Certificate.find({ cohort: cohortId }),
    Team.find({ cohort: cohortId }),
  ]);
  const gradeBy = new Map(grades.map((g) => [String(g.user), g]));
  const certBy = new Map(certs.map((c) => [String(c.user), c]));
  const teamBy = new Map(teams.map((t) => [t.id as string, t.name]));
  return enrollments
    .map((e) => {
      const g = gradeBy.get(e.user.id);
      const quiz = quizzes.get(e.user.id) ?? 0;
      const cert = certBy.get(e.user.id);
      return {
        user: { id: e.user.id as string, name: e.user.name, email: e.user.email },
        studentId: e.studentId ?? null,
        team: e.team ? { id: String(e.team), name: teamBy.get(String(e.team)) ?? "" } : null,
        scores: Object.fromEntries(MANUAL_PARTS.map((k) => [k, g?.scores?.[k] ?? null])) as Record<(typeof MANUAL_PARTS)[number], number | null>,
        quizzes: quiz,
        total: totalOf(g?.scores, quiz),
        complete: isComplete(g?.scores),
        comment: g?.comment ?? "",
        certificate: cert ? { id: cert.id as string, code: cert.code, revoked: !!cert.revokedAt } : null,
      };
    })
    .sort((a, b) => a.user.name.localeCompare(b.user.name));
}

adminProjectsRouter.get("/cohorts/:id/grades", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  res.json({ max: GRADE_PARTS, gradesReleased: cohort.gradesReleased, items: await gradeRows(cohort.id) });
});

/** Dotted $set / $unset so a save of one part never touches the others. */
function scoreOps(scores: ReturnType<typeof scoresSchema.parse> | undefined) {
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const k of MANUAL_PARTS) {
    const v = scores?.[k];
    if (v === null) unset[`scores.${k}`] = 1;
    else if (v !== undefined) set[`scores.${k}`] = v;
  }
  return { set, unset };
}

async function saveGrades(cohortId: string, adminId: string, records: { userId: string; scores?: ReturnType<typeof scoresSchema.parse>; comment?: string }[]) {
  const ids = records.map((r) => oid(r.userId, "User"));
  const members = await Enrollment.find({ cohort: cohortId, user: { $in: ids }, status: { $nin: INACTIVE_ENROLLMENT } }, "user");
  if (members.length !== new Set(ids).size) throw badRequest("Some of those people are not active members of this cohort", "NOT_A_MEMBER");
  await Grade.bulkWrite(
    records.map((r) => {
      const { set, unset } = scoreOps(r.scores);
      if (r.comment !== undefined) set.comment = r.comment;
      set.gradedBy = adminId;
      return {
        updateOne: {
          filter: { cohort: cohortId, user: r.userId },
          update: { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}), $setOnInsert: { cohort: cohortId, user: r.userId } },
          upsert: true,
        },
      };
    }),
  );
}

adminProjectsRouter.put("/cohorts/:id/grades", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  const { records } = gradesSchema.parse(req.body);
  await saveGrades(cohort.id, req.auth!.userId, records);
  res.json({ items: await gradeRows(cohort.id) });
});

/** Give every active member of a team the same project marks (functionality, UI, presentation, ...). */
adminProjectsRouter.put("/cohorts/:id/teams/:teamId/grades", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  const teamId = oid(req.params.teamId, "Team");
  if (!(await Team.exists({ _id: teamId, cohort: cohort._id }))) throw notFound("Team not found");
  const { scores } = teamGradesSchema.parse(req.body);
  const members = await Enrollment.find({ cohort: cohort._id, team: teamId, status: { $nin: INACTIVE_ENROLLMENT } }, "user");
  if (!members.length) throw badRequest("That team has no active members", "EMPTY_TEAM");
  await saveGrades(cohort.id, req.auth!.userId, members.map((m) => ({ userId: String(m.user), scores })));
  res.json({ items: await gradeRows(cohort.id) });
});

// ------------------------------------------------------------------ certificates

adminProjectsRouter.get("/cohorts/:id/certificates", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  const items = await Certificate.find({ cohort: cohort._id }).sort({ issuedAt: -1 });
  res.json({ items });
});

/**
 * Issue certificates to the listed people, or to everyone whose total reaches `minTotal` (default 50).
 * Anyone who already holds a valid one is skipped; a revoked one is reinstated with a fresh name copy.
 */
adminProjectsRouter.post("/cohorts/:id/certificates", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  const { userIds, minTotal } = issueSchema.parse(req.body);
  const rows = await gradeRows(cohort.id);
  const pool = userIds ? rows.filter((r) => userIds.includes(r.user.id)) : rows.filter((r) => r.total >= minTotal);
  if (userIds && pool.length !== new Set(userIds).size) throw badRequest("Some of those people are not active members of this cohort", "NOT_A_MEMBER");

  const prefix = (cohort.idPrefix || "EC").slice(0, 4);
  let issued = 0;
  let skipped = 0;
  for (const r of pool) {
    const existing = await Certificate.findOne({ cohort: cohort._id, user: r.user.id });
    if (existing && !existing.revokedAt) {
      skipped++;
      continue;
    }
    const fields = { name: r.user.name, studentId: r.studentId ?? undefined, cohortName: cohort.name, total: r.total, issuedAt: new Date(), issuedBy: req.auth!.userId };
    if (existing) {
      existing.set(fields);
      existing.revokedAt = undefined;
      existing.revokedReason = undefined;
      await existing.save();
    } else {
      for (let attempt = 0; ; attempt++) {
        try {
          await Certificate.create({ ...fields, code: certificateCode(prefix), cohort: cohort._id, user: r.user.id });
          break;
        } catch (err) {
          // A code clash is a one-in-a-billion event; just draw another
          if ((err as { code?: number }).code !== 11000 || attempt > 4) throw err;
        }
      }
    }
    issued++;
    const fresh = await Certificate.findOne({ cohort: cohort._id, user: r.user.id });
    await notify([r.user.id], {
      category: "certificates",
      title: "Your certificate is ready",
      body: `Your certificate for ${cohort.name} has been issued.`,
      url: `/certificates/${fresh?.code}`,
      dedupeKey: `certificate:${fresh?.id}:${fresh?.issuedAt?.getTime()}`,
    });
  }
  res.status(201).json({ issued, skipped });
});

adminProjectsRouter.post("/certificates/:cid/revoke", async (req, res) => {
  const cert = await Certificate.findById(oid(req.params.cid, "Certificate"));
  if (!cert) throw notFound("Certificate not found");
  const { reason } = revokeSchema.parse(req.body);
  cert.revokedAt = new Date();
  cert.revokedReason = reason;
  await cert.save();
  res.json({ certificate: cert });
});
