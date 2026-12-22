import type { Types } from "mongoose";
import { Cohort } from "../models/Cohort";
import { Enrollment } from "../models/Enrollment";

type Id = string | Types.ObjectId;

/** "edu-champs-5-c2ny" -> "EC5C". Numbers are kept whole, other words give their first letter. */
export const prefixFromSlug = (slug: string) =>
  slug
    .split("-")
    .filter(Boolean)
    .map((w) => (/^\d+$/.test(w) ? w : w[0]))
    .join("")
    .toUpperCase()
    .slice(0, 8) || "EC";

/** Next student ID for a cohort. The counter is incremented atomically so two people never share an ID. */
export async function nextStudentId(cohortId: Id) {
  const cohort = await Cohort.findByIdAndUpdate(cohortId, { $inc: { studentSeq: 1 } }, { returnDocument: "after" });
  if (!cohort) throw new Error("Cohort not found");
  if (!cohort.idPrefix) {
    // First ID for this cohort: fix the prefix. updateOne with a filter so a race can't overwrite another value.
    await Cohort.updateOne({ _id: cohort._id, idPrefix: { $in: [null, ""] } }, { idPrefix: prefixFromSlug(cohort.slug) });
  }
  const prefix = (await Cohort.findById(cohortId).select("idPrefix"))!.idPrefix!;
  return `${prefix}-${String(cohort.studentSeq).padStart(4, "0")}`;
}

/** The one place enrollments are created, so everyone who joins a cohort gets a student ID. */
export async function createEnrollment(userId: Id, cohortId: Id) {
  return Enrollment.create({ user: userId, cohort: cohortId, studentId: await nextStudentId(cohortId) });
}
