import "./jsonPlugin";
import { Schema, model } from "mongoose";

export const ANSWER_VISIBILITY = ["after_submit", "after_close", "never"] as const;

// Single-answer multiple choice. Each question has a short stable id so attempts can refer to it.
const questionSchema = new Schema(
  {
    id: { type: String, required: true },
    question: { type: String, required: true, trim: true },
    options: { type: [String], required: true },
    answerIndex: { type: Number, required: true },
    explanation: { type: String, trim: true },
  },
  { _id: false },
);

const quizSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true, index: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    questions: { type: [questionSchema], default: [] },

    published: { type: Boolean, default: false },
    timeLimitMinutes: { type: Number, min: 1 }, // none = untimed
    opensAt: Date,
    closesAt: Date,
    attemptsAllowed: { type: Number, default: 1, min: 1 },
    // When students may see the correct answers: right after submitting, once the quiz closes, or never
    showAnswers: { type: String, enum: ANSWER_VISIBILITY, default: "after_submit" },

    // Set once the "closing soon" reminder has gone out; cleared when the closing time changes
    reminderSentAt: Date,

    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

export const Quiz = model("Quiz", quizSchema);
