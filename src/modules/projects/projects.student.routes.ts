import { Router } from "express";
import { authenticate } from "../../middleware/auth";
import { Certificate } from "../../models/Certificate";
import { Cohort } from "../../models/Cohort";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Grade } from "../../models/Grade";
import { Submission } from "../../models/Submission";
import { Team } from "../../models/Team";
import { forbidden, notFound } from "../../utils/httpError";
import { GRADE_PARTS, MANUAL_PARTS, isComplete, quizMarks, totalOf } from "../../utils/grading";
import { oid } from "../../utils/misc";
import { submissionSchema } from "./projects.schemas";

/** Mounted at /api/cohorts, next to the main cohort routes. */
export const projectsStudentRouter = Router();
projectsStudentRouter.use(authenticate);

async function memberOf(userId: string, cohortId: string) {
  const enrollment = await Enrollment.findOne({ user: userId, cohort: cohortId, status: { $nin: INACTIVE_ENROLLMENT } });
  if (!enrollment) throw forbidden("You are not enrolled in this cohort");
  return enrollment;
}

const ownerKeyFor = (e: { team?: unknown; user: unknown }) => (e.team ? `team:${e.team}` : `user:${e.user}`);

/** Why this person can't change the submission right now, or null if they can. */
function lockReason(cohort: { submissionsCloseAt?: Date | null }, sub: { reviewStatus: string } | null, now = new Date()) {
  if (cohort.submissionsCloseAt && now > cohort.submissionsCloseAt) return "Submissions have closed.";
  if (sub?.reviewStatus === "approved") return "This project was approved, so it is locked.";
  return null;
}

projectsStudentRouter.get("/:id/submission", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  const enrollment = await memberOf(req.auth!.userId, cohortId);
  const cohort = await Cohort.findById(cohortId);
  if (!cohort) throw notFound("Cohort not found");
  const [sub, team] = await Promise.all([
    Submission.findOne({ cohort: cohortId, ownerKey: ownerKeyFor(enrollment) }),
    enrollment.team ? Team.findById(enrollment.team) : null,
  ]);
  const locked = lockReason(cohort, sub);
  res.json({
    submission: sub,
    owner: enrollment.team ? "team" : "individual",
    teamName: team?.name ?? null,
    closesAt: cohort.submissionsCloseAt ?? null,
    canEdit: !locked,
    lockedReason: locked,
  });
});

/** Create or update my team's project. Anyone on the team can do it; the last save wins. */
projectsStudentRouter.put("/:id/submission", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  const enrollment = await memberOf(req.auth!.userId, cohortId);
  const cohort = await Cohort.findById(cohortId);
  if (!cohort) throw notFound("Cohort not found");
  const body = submissionSchema.parse(req.body);
  const ownerKey = ownerKeyFor(enrollment);
  const existing = await Submission.findOne({ cohort: cohortId, ownerKey });
  const locked = lockReason(cohort, existing);
  if (locked) throw forbidden(locked, "SUBMISSION_LOCKED");

  const fields = { ...body, liveUrl: body.liveUrl ?? "", videoUrl: body.videoUrl ?? "", slidesUrl: body.slidesUrl ?? "" };
  let sub;
  if (existing) {
    existing.set(fields);
    existing.submittedBy = req.auth!.userId as never;
    // Editing after "changes requested" puts it back in the review queue
    if (existing.reviewStatus === "changes_requested") existing.reviewStatus = "pending";
    sub = await existing.save();
  } else {
    try {
      sub = await Submission.create({ ...fields, cohort: cohortId, ownerKey, team: enrollment.team, submittedBy: req.auth!.userId });
    } catch (err) {
      // Two teammates saving the first version at once: the other one won, so update theirs
      if ((err as { code?: number }).code !== 11000) throw err;
      sub = await Submission.findOneAndUpdate({ cohort: cohortId, ownerKey }, fields, { returnDocument: "after" });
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
  const [grade, quizzes] = await Promise.all([
    Grade.findOne({ cohort: cohortId, user: req.auth!.userId }),
    quizMarks(cohortId),
  ]);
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
