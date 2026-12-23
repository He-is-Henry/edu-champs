import "./jsonPlugin";
import { Schema, model } from "mongoose";

const attendanceSchema = new Schema(
  {
    session: { type: Schema.Types.ObjectId, ref: "ClassSession", required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    status: { type: String, enum: ["present", "late", "absent", "excused"], required: true },
    markedBy: { type: Schema.Types.ObjectId, ref: "User" },
    // "auto" = the student opened the meeting link through the site; "manual" = an admin set it.
    // Auto marks never overwrite a manual one.
    source: { type: String, enum: ["auto", "manual"], default: "manual" },
    joinedAt: Date,
  },
  { timestamps: true },
);

attendanceSchema.index({ session: 1, user: 1 }, { unique: true });
attendanceSchema.index({ user: 1 });

export const Attendance = model("Attendance", attendanceSchema);
