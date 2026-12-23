import "./jsonPlugin";
import { Schema, model } from "mongoose";

/**
 * One project per team. People without a team submit on their own.
 * `ownerKey` ("team:<id>" or "user:<id>") makes "one per owner per cohort" a database guarantee.
 */
const submissionSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true },
    ownerKey: { type: String, required: true },
    team: { type: Schema.Types.ObjectId, ref: "Team", default: null },
    submittedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    title: { type: String, required: true, trim: true },
    summary: { type: String, required: true, trim: true },
    repoUrl: { type: String, required: true, trim: true },
    liveUrl: { type: String, trim: true },
    videoUrl: { type: String, trim: true },
    slidesUrl: { type: String, trim: true },
    reviewStatus: { type: String, enum: ["pending", "approved", "changes_requested"], default: "pending" },
    feedback: { type: String, trim: true },
    reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: Date,
    // Shown on the public showcase. Only approved work can be featured.
    featured: { type: Boolean, default: false },
  },
  { timestamps: true },
);

submissionSchema.index({ cohort: 1, ownerKey: 1 }, { unique: true });
submissionSchema.index({ featured: 1 });

export const Submission = model("Submission", submissionSchema);
