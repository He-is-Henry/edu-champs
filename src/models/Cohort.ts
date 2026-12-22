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
    // One shareable code per cohort. Students use it on signup or to join another cohort.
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
