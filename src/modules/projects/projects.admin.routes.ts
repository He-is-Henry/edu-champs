import { Router } from "express";
import { Types } from "mongoose";
import { Certificate } from "../../models/Certificate";
import { Cohort } from "../../models/Cohort";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Grade } from "../../models/Grade";
import { Submission } from "../../models/Submission";
import { Team } from "../../models/Team";
import { User } from "../../models/User";
import { badRequest, conflict, notFound } from "../../utils/httpError";
import { certificateCode } from "../../utils/certificateCode";
import { GRADE_PARTS, MANUAL_PARTS, isComplete, quizMarks, totalOf } from "../../utils/grading";
import { oid } from "../../utils/misc";
import { gradesSchema, issueSchema, projectSettingsSchema, reviewSchema, revokeSchema, scoresSchema, teamGradesSchema } from "./projects.schemas";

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
  if (body.gradesReleased !== undefined) cohort.gradesReleased = body.gradesReleased;
  if (body.submissionsCloseAt !== undefined) cohort.submissionsCloseAt = body.submissionsCloseAt ?? undefined;
  await cohort.save();
  res.json({ gradesReleased: cohort.gradesReleased, submissionsCloseAt: cohort.submissionsCloseAt ?? null });
});

// ------------------------------------------------------------------ submissions

adminProjectsRouter.get("/cohorts/:id/submissions", async (req, res) => {
  const cohort = await loadCohort(req.params.id);
  const [subs, teams, enrollments] = await Promise.all([
    Submission.find({ cohort: cohort._id }).sort({ createdAt: 1 }),
    Team.find({ cohort: cohort._id }).sort({ name: 1 }),
    Enrollment.find({ cohort: cohort._id, status: { $nin: INACTIVE_ENROLLMENT } }).populate<{ user: InstanceType<typeof User> }>("user", "name"),
  ]);
  const teamName = new Map(teams.map((t) => [t.id as string, t.name]));
  const membersOf = (key: string) =>
    enrollments.filter((e) => (e.team ? `team:${e.team}` : `user:${e.user.id}`) === key).map((e) => e.user.name);

  const items = subs.map((s) => ({
    ...s.toJSON(),
    teamName: s.team ? (teamName.get(String(s.team)) ?? null) : null,
    members: membersOf(s.ownerKey),
  }));
  // Teams (and people with no team) that haven't submitted yet
  const have = new Set(subs.map((s) => s.ownerKey));
  const missing = [
    ...teams.filter((t) => !have.has(`team:${t.id}`) && membersOf(`team:${t.id}`).length).map((t) => ({ name: t.name, members: membersOf(`team:${t.id}`) })),
    ...enrollments.filter((e) => !e.team && !have.has(`user:${e.user.id}`)).map((e) => ({ name: null, members: [e.user.name] })),
  ];
  res.json({ items, missing });
});

adminProjectsRouter.patch("/submissions/:sid", async (req, res) => {
  const sub = await Submission.findById(oid(req.params.sid, "Submission"));
  if (!sub) throw notFound("Submission not found");
  const body = reviewSchema.parse(req.body);
  if (body.reviewStatus) {
    sub.reviewStatus = body.reviewStatus;
    sub.reviewedBy = new Types.ObjectId(req.auth!.userId);
    sub.reviewedAt = new Date();
    if (body.reviewStatus !== "approved") sub.featured = false;
  }
  if (body.feedback !== undefined) sub.feedback = body.feedback;
  if (body.featured !== undefined) {
    if (body.featured && sub.reviewStatus !== "approved") throw conflict("Approve the project before featuring it.", "NOT_APPROVED");
    sub.featured = body.featured;
  }
  await sub.save();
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
