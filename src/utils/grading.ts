import { Types } from "mongoose";
import { Quiz } from "../models/Quiz";
import { QuizAttempt } from "../models/QuizAttempt";

/** Marks available for each part. They add up to 100. */
export const GRADE_PARTS = {
  research: 10,
  quizzes: 10,
  collaboration: 15,
  functionality: 30,
  ui: 15,
  presentation: 20,
} as const;

export const MANUAL_PARTS = ["research", "collaboration", "functionality", "ui", "presentation"] as const;
export type ManualPart = (typeof MANUAL_PARTS)[number];

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Quiz marks (out of 10) per user: the average of their best percentage across the cohort's published quizzes.
 * A quiz they never took counts as 0, so skipping quizzes costs marks.
 */
export async function quizMarks(cohortId: string): Promise<Map<string, number>> {
  const quizzes = await Quiz.find({ cohort: cohortId, published: true }, "questions");
  const out = new Map<string, number>();
  if (!quizzes.length) return out;
  const totals = new Map(quizzes.map((q) => [q.id as string, q.questions.length]));
  const attempts = await QuizAttempt.aggregate([
    { $match: { quiz: { $in: quizzes.map((q) => new Types.ObjectId(q.id)) }, status: "submitted" } },
    { $group: { _id: { quiz: "$quiz", user: "$user" }, best: { $max: "$score" } } },
  ]);
  const percent = new Map<string, number>(); // `${user}` -> sum of best percentages
  for (const a of attempts) {
    const total = totals.get(String(a._id.quiz)) ?? 0;
    if (!total) continue;
    const u = String(a._id.user);
    percent.set(u, (percent.get(u) ?? 0) + (a.best ?? 0) / total);
  }
  for (const [u, sum] of percent) out.set(u, round((sum / quizzes.length) * GRADE_PARTS.quizzes));
  return out;
}

export function totalOf(scores: Partial<Record<ManualPart, number | null | undefined>> | null | undefined, quizzes: number) {
  const manual = MANUAL_PARTS.reduce((s, k) => s + (scores?.[k] ?? 0), 0);
  return round(manual + quizzes);
}

/** True once every hand-marked part has a score. */
export const isComplete = (scores: Partial<Record<ManualPart, number | null | undefined>> | null | undefined) =>
  MANUAL_PARTS.every((k) => typeof scores?.[k] === "number");
