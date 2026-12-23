import "./jsonPlugin";
import { Schema, model } from "mongoose";

const quizAttemptSchema = new Schema(
  {
    quiz: { type: Schema.Types.ObjectId, ref: "Quiz", required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    attemptNo: { type: Number, required: true },
    status: { type: String, enum: ["in_progress", "submitted"], default: "in_progress" },
    startedAt: { type: Date, default: Date.now },
    submittedAt: Date,
    // question id -> chosen option index
    answers: { type: Map, of: Number, default: {} },
    score: Number,
    total: Number,
    // Submitted after the time limit (plus a short grace period)
    timedOut: { type: Boolean, default: false },
  },
  { timestamps: true },
);

quizAttemptSchema.index({ quiz: 1, user: 1, attemptNo: 1 }, { unique: true });
quizAttemptSchema.index({ user: 1 });

export const QuizAttempt = model("QuizAttempt", quizAttemptSchema);
