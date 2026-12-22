import "./jsonPlugin";
import { Schema, model } from "mongoose";

// Membership lives on Enrollment.team, so a team has no members array to keep in sync.
const teamSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true, index: true },
    name: { type: String, required: true, trim: true },
    project: { type: String, trim: true },
  },
  { timestamps: true },
);

export const Team = model("Team", teamSchema);
