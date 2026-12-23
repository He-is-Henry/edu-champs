import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ANSWER_VISIBILITY } from "../../models/Quiz";

const LETTERS = "ABCDEF";

/** What the admin pastes (or the AI produces): the answer is a letter, matching the option order. */
export const importQuestionSchema = z
  .object({
    question: z.string().trim().min(3, "Question text is required").max(1000),
    options: z.array(z.string().trim().min(1, "Option can't be empty").max(500)).min(2, "Need at least 2 options").max(6, "At most 6 options"),
    answer: z.string().trim().length(1, "Answer must be a single letter such as B"),
    explanation: z.string().trim().max(1000).optional(),
  })
  .superRefine((q, ctx) => {
    const i = LETTERS.indexOf(q.answer.toUpperCase());
    if (i < 0 || i >= q.options.length) {
      ctx.addIssue({ code: "custom", path: ["answer"], message: `Answer must be one of ${LETTERS.slice(0, q.options.length).split("").join(", ")}` });
    }
  });

export const importQuizSchema = z.object({
  title: z.string().trim().min(2, "Title is required").max(150),
  description: z.string().trim().max(1000).optional(),
  questions: z.array(importQuestionSchema).min(1, "Add at least one question").max(200, "At most 200 questions"),
});

/** The shape stored in the database: answerIndex instead of a letter, and a stable id per question. */
export const toStoredQuestions = (qs: z.infer<typeof importQuestionSchema>[]) =>
  qs.map((q) => ({
    id: randomUUID().slice(0, 8),
    question: q.question,
    options: q.options,
    answerIndex: LETTERS.indexOf(q.answer.toUpperCase()),
    explanation: q.explanation || undefined,
  }));

/** The form editor and the JSON import both send questions in the lettered shape. */
export const settingsSchema = z.object({
  published: z.boolean().optional(),
  timeLimitMinutes: z.number().int().min(1).max(600).nullable().optional(),
  opensAt: z.coerce.date().nullable().optional(),
  closesAt: z.coerce.date().nullable().optional(),
  attemptsAllowed: z.number().int().min(1).max(20).optional(),
  showAnswers: z.enum(ANSWER_VISIBILITY).optional(),
});

const checkWindow = (b: { opensAt?: Date | null; closesAt?: Date | null }) => !b.opensAt || !b.closesAt || b.closesAt > b.opensAt;

export const createQuizSchema = importQuizSchema
  .extend(settingsSchema.shape)
  .refine(checkWindow, { message: "Closing time must be after opening time", path: ["closesAt"] });

export const updateQuizSchema = importQuizSchema
  .partial()
  .extend(settingsSchema.shape)
  .refine(checkWindow, { message: "Closing time must be after opening time", path: ["closesAt"] });

export const parseJsonSchema = z.object({ json: z.string().min(2).max(500_000) });

// Out-of-range options and unknown question ids are dropped when grading, so they aren't an error here
export const submitSchema = z.object({ answers: z.record(z.string(), z.number().int()) });
