import "./jsonPlugin";
import { Schema, model } from "mongoose";

const cohortSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, trim: true },
    status: { type: String, enum: ["draft", "active", "completed"], default: "active" },
    startDate: Date,
    endDate: Date,
    sprints: [
      {
        name: { type: String, required: true },
        startsAt: Date,
        endsAt: Date,
      },
    ],
    // Student IDs look like EC5C-0001: a short prefix plus a running number per cohort.
    idPrefix: { type: String, uppercase: true, trim: true },
    studentSeq: { type: Number, default: 0 },
    // Legacy: deadlines now live on each Task. Kept only so the migration can carry an old value over.
    submissionsCloseAt: Date,
    // Grades stay hidden from students until released.
    gradesReleased: { type: Boolean, default: false },
    // Open cohorts show on the public /apply page. Admins accept or reject each application.
    applications: {
      open: { type: Boolean, default: false },
      closesAt: Date,
    },
    // Optional direct invite: one shareable code that skips the application step.
    invite: {
      code: { type: String, uppercase: true, trim: true },
      enabled: { type: Boolean, default: true },
      expiresAt: Date,
    },
  },
  { timestamps: true },
);

cohortSchema.index({ "invite.code": 1 }, { unique: true, sparse: true });

export const Cohort = model("Cohort", cohortSchema);
