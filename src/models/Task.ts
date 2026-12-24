import "./jsonPlugin";
import { Schema, model } from "mongoose";

/**
 * Something students hand in. A cohort can have any number of them:
 * - a project (done as a team unless set to individual), which may be marked as a final project
 * - an assignment (always individual)
 */
const taskSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true, index: true },
    kind: { type: String, enum: ["project", "assignment"], required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    isFinal: { type: Boolean, default: false },
    mode: { type: String, enum: ["team", "individual"], required: true },
    dueAt: Date,
    // Drafts are only visible to admins
    published: { type: Boolean, default: false },
    // Set once the "due tomorrow" reminder has gone out
    reminderSentAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

export const Task = model("Task", taskSchema);
