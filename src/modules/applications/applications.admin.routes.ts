import { notify } from "../../utils/notify";
import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { APPLICATION_STATUSES, Application } from "../../models/Application";
import { Cohort } from "../../models/Cohort";
import { conflict, notFound } from "../../utils/httpError";
import { oid } from "../../utils/misc";
import { applicationSettingsSchema, rejectSchema } from "./applications.schemas";
import { acceptApplication } from "./applications.service";

// Mounted inside the admin router, so every route here already requires an admin.
export const adminApplicationsRouter = Router();

adminApplicationsRouter.get("/cohorts/:id/applications", async (req, res) => {
  const cohort = oid(req.params.id, "Cohort");
  const { status } = z.object({ status: z.enum(APPLICATION_STATUSES).optional() }).parse(req.query);
  const [items, grouped] = await Promise.all([
    Application.find({ cohort, ...(status ? { status } : {}) })
      .sort({ createdAt: -1 })
      .limit(500)
      .select("-ip"),
    Application.aggregate([{ $match: { cohort: new Types.ObjectId(cohort) } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0]));
  for (const g of grouped) counts[g._id as string] = g.count;
  res.json({ items, counts });
});

adminApplicationsRouter.put("/cohorts/:id/applications-settings", async (req, res) => {
  const body = applicationSettingsSchema.parse(req.body);
  const update: Record<string, unknown> = {};
  if (body.open !== undefined) update["applications.open"] = body.open;
  if (body.closesAt !== undefined) update["applications.closesAt"] = body.closesAt;
  const cohort = await Cohort.findByIdAndUpdate(oid(req.params.id, "Cohort"), update, { returnDocument: "after" });
  if (!cohort) throw notFound("Cohort not found");
  res.json(cohort);
});

const load = async (id: string) => {
  const application = await Application.findById(oid(id, "Application"));
  if (!application) throw notFound("Application not found");
  return application;
};

adminApplicationsRouter.post("/applications/:aid/accept", async (req, res) => {
  const application = await load(req.params.aid);
  const { enrollment } = await acceptApplication(application, req.auth!.userId);
  await notify([String(application.user)], {
    category: "applications",
    title: "You're in!",
    body: enrollment.studentId ? `Your application was accepted. Your student ID is ${enrollment.studentId}.` : "Your application was accepted.",
    url: `/cohorts/${application.cohort}`,
    dedupeKey: `application:${application.id}:enrolled`,
  });
  res.json({ application, studentId: enrollment.studentId });
});

adminApplicationsRouter.post("/applications/:aid/reject", async (req, res) => {
  const { reason } = rejectSchema.parse(req.body);
  const application = await load(req.params.aid);
  if (application.status === "enrolled") throw conflict("This applicant is already enrolled", "ALREADY_ENROLLED");
  application.status = "rejected";
  application.rejectionReason = reason;
  application.decidedAt = new Date();
  application.decidedBy = req.auth!.userId as never;
  await application.save();
  await notify([String(application.user)], {
    category: "applications",
    title: "Update on your application",
    body: reason ? `Your application wasn't accepted this time. ${reason}` : "Your application wasn't accepted this time.",
    url: "/dashboard",
    dedupeKey: `application:${application.id}:rejected`,
  });
  res.json(application);
});
