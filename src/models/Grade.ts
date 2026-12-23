import "./jsonPlugin";
import { Schema, model } from "mongoose";

/** Hand-marked parts of a student's grade. The quiz part is worked out from quiz results, never stored. */
const gradeSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    scores: {
      research: Number,
      collaboration: Number,
      functionality: Number,
      ui: Number,
      presentation: Number,
    },
    comment: { type: String, trim: true },
    gradedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

gradeSchema.index({ cohort: 1, user: 1 }, { unique: true });

export const Grade = model("Grade", gradeSchema);
