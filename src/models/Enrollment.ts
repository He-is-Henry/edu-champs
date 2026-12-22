import "./jsonPlugin";
import { Schema, model } from "mongoose";

// A user can belong to many cohorts over time. This is the history shown as badges on a profile.
const enrollmentSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true },
    team: { type: Schema.Types.ObjectId, ref: "Team", default: null },
    status: { type: String, enum: ["active", "completed", "withdrawn"], default: "active" },
  },
  { timestamps: true },
);

enrollmentSchema.index({ user: 1, cohort: 1 }, { unique: true });
enrollmentSchema.index({ cohort: 1 });

export const Enrollment = model("Enrollment", enrollmentSchema);
