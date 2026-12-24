import "./jsonPlugin";
import { Schema, model } from "mongoose";

// One document per logged-in device/browser. Revoking it kills access immediately,
// because every authenticated request checks that its session is still live.
const authSessionSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    refreshHash: { type: String, required: true, unique: true },
    // Previous hash kept briefly so two tabs refreshing at once don't log each other out
    prevRefreshHash: { type: String, index: true, sparse: true },
    rotatedAt: Date,

    ip: String,
    userAgent: String,
    device: { browser: String, os: String, type: { type: String } },
    location: { country: String, region: String, city: String, label: String },

    lastUsedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokedReason: String,
  },
  { timestamps: true },
);

// Dead sessions are useless, so they are cleaned up 30 days after they expire or are revoked
authSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
authSessionSchema.index({ revokedAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

export const AuthSession = model("AuthSession", authSessionSchema);
