import "./jsonPlugin";
import { Schema, model } from "mongoose";

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ["admin", "student"], default: "student" },
    country: { type: String, trim: true },
    // IANA zone such as "Africa/Lagos". Detected by the browser, and the user can change it.
    timezone: { type: String, trim: true },
    // What this person wants to hear about. Everything is on until they switch it off.
    notifyPrefs: {
      sessions: { type: Boolean, default: true },
      quizzes: { type: Boolean, default: true },
      tasks: { type: Boolean, default: true },
      projects: { type: Boolean, default: true },
      grades: { type: Boolean, default: true },
      certificates: { type: Boolean, default: true },
      applications: { type: Boolean, default: true },
      announcements: { type: Boolean, default: true },
      quizClosing: { type: Boolean, default: true },
      schedule: { type: Boolean, default: true },
      newApplications: { type: Boolean, default: true },
    },
    status: { type: String, enum: ["active", "suspended"], default: "active" },
    // Kept so a change can be reviewed, and reverted once email sending exists
    previousEmail: String,
    emailChangedAt: Date,
    suspendedReason: String,
    suspendedAt: Date,
    suspendedBy: { type: Schema.Types.ObjectId, ref: "User" },
    mustChangePassword: { type: Boolean, default: false },
    lastLoginAt: Date,
  },
  { timestamps: true },
);

userSchema.set("toJSON", {
  transform: (_doc, ret: Record<string, unknown>) => {
    delete ret.passwordHash;
    delete ret.__v;
    return ret;
  },
});

export const User = model("User", userSchema);
