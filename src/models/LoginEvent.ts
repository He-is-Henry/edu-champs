import "./jsonPlugin";
import { Schema, model } from "mongoose";
import { env } from "../config/env";

export const LOGIN_EVENT_TYPES = [
  "signup",
  "login",
  "login_failed",
  "logout",
  "session_revoked",
  "password_changed",
  "password_reset",
  "email_changed",
  "account_suspended",
] as const;

// Append-only audit trail. The app never edits it; MongoDB drops entries older than LOGIN_EVENT_RETENTION_DAYS.
const loginEventSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", index: true }, // empty for unknown emails
    email: String,
    type: { type: String, enum: LOGIN_EVENT_TYPES, required: true },
    reason: String,
    actor: { type: Schema.Types.ObjectId, ref: "User" }, // admin who caused it, if any
    session: { type: Schema.Types.ObjectId, ref: "AuthSession" },

    ip: String,
    userAgent: String,
    device: { browser: String, os: String, type: { type: String } },
    location: { country: String, region: String, city: String, label: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

loginEventSchema.index({ user: 1, createdAt: -1 });
loginEventSchema.index({ createdAt: -1 });
loginEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: env.LOGIN_EVENT_RETENTION_DAYS * 24 * 3600 });

export const LoginEvent = model("LoginEvent", loginEventSchema);
