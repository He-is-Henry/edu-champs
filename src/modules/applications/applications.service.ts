import { Application } from "../../models/Application";
import { Cohort } from "../../models/Cohort";
import { Enrollment } from "../../models/Enrollment";
import { User } from "../../models/User";
import { conflict, forbidden, notFound } from "../../utils/httpError";
import { createEnrollment } from "../../utils/enroll";

type ApplicationDoc = InstanceType<typeof Application>;

/** A cohort is open when an admin switched applications on, it's not over, and the deadline hasn't passed. */
export function openCohortFilter(now = new Date()) {
  return {
    "applications.open": true,
    status: { $in: ["active", "draft"] as ("active" | "draft")[] },
    $or: [{ "applications.closesAt": null }, { "applications.closesAt": { $exists: false } }, { "applications.closesAt": { $gt: now } }],
  };
}

export async function findOpenCohort(slug: string) {
  const cohort = await Cohort.findOne({ slug: slug.toLowerCase(), ...openCohortFilter() });
  if (!cohort) throw notFound("This cohort is not accepting applications", "COHORT_CLOSED");
  return cohort;
}

/** Put an account into the cohort. Someone an admin removed stays out until restored. */
export async function enrollUser(userId: string, cohortId: string) {
  const existing = await Enrollment.findOne({ user: userId, cohort: cohortId });
  if (existing?.status === "removed") {
    throw conflict("This person was removed from the cohort. Restore them from the members list instead.", "REMOVED_FROM_COHORT");
  }
  if (!existing) return createEnrollment(userId, cohortId);
  if (existing.status === "withdrawn") {
    existing.status = "active";
    await existing.save();
  }
  return existing;
}

/** Accepting enrols the applicant straight away and gives them a student ID. */
export async function acceptApplication(application: ApplicationDoc, adminId: string) {
  if (application.status === "enrolled") throw conflict("This applicant is already enrolled", "ALREADY_ENROLLED");
  const user = await User.findById(application.user);
  if (!user) throw notFound("This applicant's account no longer exists");
  if (user.status !== "active") throw forbidden("This person's account is suspended", "ACCOUNT_SUSPENDED");

  const enrollment = await enrollUser(user.id, String(application.cohort));
  application.status = "enrolled";
  application.decidedAt = new Date();
  application.decidedBy = adminId as never;
  application.rejectionReason = undefined;
  await application.save();
  return { application, enrollment };
}
