import "./jsonPlugin";
import { Schema, model } from "mongoose";

export const NOTIFY_CATEGORIES = ["sessions", "quizzes", "tasks", "projects", "grades", "certificates", "applications", "announcements", "quizClosing", "schedule", "newApplications"] as const;
/** Only offered to admins */
export const ADMIN_CATEGORIES: readonly NotifyCategory[] = ["newApplications"];
export type NotifyCategory = (typeof NOTIFY_CATEGORIES)[number];

/** The in-app inbox. A push is just a nudge to open one of these. */
const notificationSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    category: { type: String, enum: NOTIFY_CATEGORIES, required: true },
    title: { type: String, required: true },
    body: { type: String, default: "" },
    // Where tapping it goes (an app path such as /cohorts/abc)
    url: { type: String, default: "/dashboard" },
    // Makes "tell this person about X" safe to repeat: the second attempt is a no-op
    dedupeKey: { type: String, required: true },
    readAt: Date,
  },
  { timestamps: true },
);

notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, dedupeKey: 1 }, { unique: true });
// The inbox keeps 90 days
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

export const Notification = model("Notification", notificationSchema);
