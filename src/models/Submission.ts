import "./jsonPlugin";
import { Schema, model } from "mongoose";

/**
 * One submission per owner per task. For team tasks the owner is the team; people without a team, and
 * individual tasks, use the person.
 * `ownerKey` ("team:<id>" or "user:<id>") makes "one per owner per cohort" a database guarantee.
 */
const submissionSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true },
    task: { type: Schema.Types.ObjectId, ref: "Task", required: true },
    ownerKey: { type: String, required: true },
    team: { type: Schema.Types.ObjectId, ref: "Team", default: null },
    submittedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    title: { type: String, required: true, trim: true },
    // Projects need a summary and a code link. Assignments need an answer or a link (the task kind decides, see the routes).
    summary: { type: String, default: "", trim: true },
    repoUrl: { type: String, default: "", trim: true },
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

submissionSchema.index({ task: 1, ownerKey: 1 }, { unique: true });
submissionSchema.index({ cohort: 1 });
submissionSchema.index({ featured: 1 });

export const Submission = model("Submission", submissionSchema);
