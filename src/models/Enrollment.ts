import "./jsonPlugin";
import { Schema, model } from "mongoose";

/** Enrollment statuses that no longer give access to the cohort. */
export const INACTIVE_ENROLLMENT: ("withdrawn" | "removed")[] = ["withdrawn", "removed"];

// A user can belong to many cohorts over time. This is the history shown as badges on a profile.
const enrollmentSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true },
    team: { type: Schema.Types.ObjectId, ref: "Team", default: null },
    // Issued when someone joins a cohort, e.g. EC5C-0001. Kept even if they are later removed.
    studentId: String,
    status: { type: String, enum: ["active", "completed", "withdrawn", "removed"], default: "active" },
    // Set when an admin removes someone from the cohort. The account itself is untouched.
    removedReason: String,
    removedAt: Date,
    removedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

enrollmentSchema.index({ user: 1, cohort: 1 }, { unique: true });
enrollmentSchema.index({ cohort: 1 });
// Partial, not sparse: a sparse compound index still indexes rows whose studentId is missing,
// so older enrollments without an ID would collide with each other.
enrollmentSchema.index(
  { cohort: 1, studentId: 1 },
  { unique: true, partialFilterExpression: { studentId: { $type: "string" } } },
);

export const Enrollment = model("Enrollment", enrollmentSchema);
