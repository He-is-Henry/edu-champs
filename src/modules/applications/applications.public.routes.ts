import { adminIds, notify } from "../../utils/notify";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { env } from "../../config/env";
import { Application } from "../../models/Application";
import { Cohort } from "../../models/Cohort";
import { Enrollment } from "../../models/Enrollment";
import { authenticate } from "../../middleware/auth";
import { User } from "../../models/User";
import { getClientInfo } from "../../utils/clientInfo";
import { conflict, forbidden, notFound } from "../../utils/httpError";
import { applySchema } from "./applications.schemas";
import { findOpenCohort, openCohortFilter } from "./applications.service";

// No login needed here, so nothing in this router may reveal anything private.
export const publicRouter = Router();

const applyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: () => env.NODE_ENV === "test",
  message: { error: { message: "Too many applications from this network. Try again later.", code: "RATE_LIMITED" } },
});

const publicCohort = (c: InstanceType<typeof Cohort>) => ({
  id: c.id,
  name: c.name,
  slug: c.slug,
  description: c.description,
  startDate: c.startDate,
  endDate: c.endDate,
  sprints: c.sprints,
  closesAt: c.applications?.closesAt ?? null,
});

publicRouter.get("/cohorts", async (_req, res) => {
  const cohorts = await Cohort.find(openCohortFilter()).sort({ startDate: 1, createdAt: -1 });
  res.json({ items: cohorts.map(publicCohort) });
});

publicRouter.get("/cohorts/:slug", async (req, res) => {
  res.json(publicCohort(await findOpenCohort(String(req.params.slug))));
});

// Applying needs an account, so the applicant is always a known user.
publicRouter.post("/cohorts/:slug/apply", authenticate, applyLimiter, async (req, res) => {
  const cohort = await findOpenCohort(String(req.params.slug));
  const body = applySchema.parse(req.body);
  const user = await User.findById(req.auth!.userId);
  if (!user) throw notFound("User not found");

  const enrollment = await Enrollment.findOne({ user: user._id, cohort: cohort._id }).select("status");
  if (enrollment?.status === "removed") {
    throw forbidden("You can't apply to this cohort. Please contact an Edu-Champs admin.", "REMOVED_FROM_COHORT");
  }
  if (enrollment && enrollment.status !== "withdrawn") throw conflict("You are already in this cohort.", "ALREADY_ENROLLED");
  if (await Application.exists({ cohort: cohort._id, user: user._id, status: "pending" })) {
    throw conflict("You have already applied to this cohort. We will review it soon.", "ALREADY_APPLIED");
  }

  const application = await Application.create({
    ...body,
    name: user.name,
    email: user.email,
    country: user.country ?? "Not set",
    cohort: cohort._id,
    user: user._id,
    ip: getClientInfo(req).ip,
  });
  await notify(await adminIds(), {
    category: "newApplications",
    title: `New application: ${user.name}`,
    body: `For ${cohort.name}. Open the cohort to review it.`,
    url: `/admin/cohorts/${cohort.id}`,
    dedupeKey: `application:${application.id}`,
  });
  res.status(201).json({ ok: true, cohort: { name: cohort.name, slug: cohort.slug } });
});

/** The logged-in user's own applications, so the apply page can show where they stand. */
publicRouter.get("/my-applications", authenticate, async (req, res) => {
  const items = await Application.find({ user: req.auth!.userId })
    .sort({ createdAt: -1 })
    .populate("cohort", "name slug")
    .select("cohort status createdAt rejectionReason");
  res.json({ items });
});
