import "./jsonPlugin";
import { Schema, model } from "mongoose";

/** Name and cohort are copied at issue time so a certificate never changes under the holder. */
const certificateSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true },
    studentId: String,
    cohortName: { type: String, required: true },
    total: Number,
    issuedAt: { type: Date, default: Date.now },
    issuedBy: { type: Schema.Types.ObjectId, ref: "User" },
    revokedAt: Date,
    revokedReason: String,
  },
  { timestamps: true },
);

certificateSchema.index({ cohort: 1, user: 1 }, { unique: true });

export const Certificate = model("Certificate", certificateSchema);
