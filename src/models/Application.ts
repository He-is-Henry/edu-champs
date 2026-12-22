import "./jsonPlugin";
import { Schema, model } from "mongoose";

export const APPLICATION_STATUSES = ["pending", "enrolled", "rejected"] as const;
export const EXPERIENCE_LEVELS = ["beginner", "intermediate", "advanced"] as const;

// A logged-in user asking to join an open cohort. An account is required, so the applicant's
// identity is always a user. name/email/country are a snapshot taken at the time of applying.
//   pending  -> waiting for an admin
//   enrolled -> accepted, and now a member of the cohort (with a student ID)
//   rejected -> declined
const applicationSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    country: { type: String, required: true, trim: true },
    level: { type: String, enum: EXPERIENCE_LEVELS, required: true },
    github: { type: String, trim: true },
    motivation: { type: String, required: true, trim: true },
    status: { type: String, enum: APPLICATION_STATUSES, default: "pending" },

    decidedAt: Date,
    decidedBy: { type: Schema.Types.ObjectId, ref: "User" },
    rejectionReason: String,

    user: { type: Schema.Types.ObjectId, ref: "User", required: true },

    ip: String,
  },
  { timestamps: true },
);

// One pending application per person per cohort. A rejected person may apply again.
applicationSchema.index({ cohort: 1, user: 1 }, { unique: true, partialFilterExpression: { status: "pending" } });
applicationSchema.index({ cohort: 1, status: 1, createdAt: -1 });

export const Application = model("Application", applicationSchema);
