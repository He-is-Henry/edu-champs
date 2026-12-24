import "./jsonPlugin";
import { Schema, model } from "mongoose";

const classSessionSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true, index: true },
    sprint: { type: String, trim: true },
    title: { type: String, required: true, trim: true },
    kind: { type: String, enum: ["live", "team"], default: "live" },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    meetUrl: { type: String, trim: true },
    recordingUrl: { type: String, trim: true },
    notes: { type: String, trim: true },
    // Set once the "starting soon" notification has gone out, so it is never sent twice
    reminderSentAt: Date,
  },
  { timestamps: true },
);

export const ClassSession = model("ClassSession", classSessionSchema);
