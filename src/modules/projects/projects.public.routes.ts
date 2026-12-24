import { Router } from "express";
import { Certificate } from "../../models/Certificate";
import { Cohort } from "../../models/Cohort";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Submission } from "../../models/Submission";
import { Task } from "../../models/Task";
import { Team } from "../../models/Team";
import { User } from "../../models/User";
import { notFound } from "../../utils/httpError";

/** No login needed. Mounted at /api/public next to the application routes. */
export const projectsPublicRouter = Router();

/** Anyone can check a certificate. Revoked ones say so without revealing the holder. */
projectsPublicRouter.get("/certificates/:code", async (req, res) => {
  const cert = await Certificate.findOne({ code: req.params.code.toUpperCase().trim() });
  if (!cert) throw notFound("No certificate with that code", "CERTIFICATE_NOT_FOUND");
  if (cert.revokedAt) return res.json({ valid: false, code: cert.code, cohortName: cert.cohortName });
  res.json({
    valid: true,
    code: cert.code,
    name: cert.name,
    studentId: cert.studentId ?? null,
    cohortName: cert.cohortName,
    issuedAt: cert.issuedAt,
  });
});

/** Approved projects an admin chose to feature. Only names and links are shown, never emails. */
projectsPublicRouter.get("/showcase", async (req, res) => {
  const slug = typeof req.query.cohort === "string" ? req.query.cohort.toLowerCase() : undefined;
  const cohorts = await Cohort.find({ status: { $ne: "draft" }, ...(slug ? { slug } : {}) }, "name slug");
  const byId = new Map(cohorts.map((c) => [c.id as string, c]));
  const subs = await Submission.find({ cohort: { $in: cohorts.map((c) => c._id) }, featured: true, reviewStatus: "approved" }).sort({ updatedAt: -1 });
  const tasks = await Task.find({ _id: { $in: subs.map((x) => x.task) } }, "isFinal");
  const finalTask = new Set(tasks.filter((t) => t.isFinal).map((t) => t.id as string));
  const teams = await Team.find({ _id: { $in: subs.map((s) => s.team).filter(Boolean) } }, "name");
  const teamName = new Map(teams.map((t) => [t.id as string, t.name]));

  const items = await Promise.all(
    subs.map(async (s) => {
      const enrolls = await Enrollment.find(
        s.team
          ? { cohort: s.cohort, team: s.team, status: { $nin: INACTIVE_ENROLLMENT } }
          : { cohort: s.cohort, user: s.submittedBy, status: { $nin: INACTIVE_ENROLLMENT } },
        "user",
      ).populate<{ user: InstanceType<typeof User> }>("user", "name");
      const cohort = byId.get(String(s.cohort))!;
      return {
        id: s.id,
        title: s.title,
        summary: s.summary,
        repoUrl: s.repoUrl,
        liveUrl: s.liveUrl || null,
        videoUrl: s.videoUrl || null,
        slidesUrl: s.slidesUrl || null,
        isFinal: finalTask.has(String(s.task)),
        team: s.team ? (teamName.get(String(s.team)) ?? null) : null,
        members: enrolls.map((e) => e.user.name).sort(),
        cohort: { name: cohort.name, slug: cohort.slug },
      };
    }),
  );
  res.json({ items });
});
