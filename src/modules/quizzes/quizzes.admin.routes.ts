import { cohortMemberIds, notify } from "../../utils/notify";
import { Router } from "express";
import { ZodError } from "zod";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Cohort } from "../../models/Cohort";
import { Quiz } from "../../models/Quiz";
import { QuizAttempt } from "../../models/QuizAttempt";
import { badRequest, conflict, notFound } from "../../utils/httpError";
import { oid } from "../../utils/misc";
import { createQuizSchema, importQuizSchema, parseJsonSchema, toStoredQuestions, updateQuizSchema } from "./quizzes.schemas";

// Mounted inside the admin router, so every route here already requires an admin.
export const adminQuizzesRouter = Router();

const LETTERS = "ABCDEF";

/** Admin view of a quiz, with answers as letters so the editor and the JSON import use the same shape. */
const adminView = (quiz: InstanceType<typeof Quiz>, attempts = 0) => ({
  ...quiz.toJSON(),
  questions: quiz.questions.map((q) => ({
    id: q.id,
    question: q.question,
    options: q.options,
    answer: LETTERS[q.answerIndex],
    explanation: q.explanation,
  })),
  attempts,
});

/** Settings are `null` to clear (no time limit, no open/close time). */
function settingsUpdate(body: ReturnType<typeof updateQuizSchema.parse>) {
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const k of ["published", "attemptsAllowed", "showAnswers", "title", "description"] as const) {
    if (body[k] !== undefined) set[k] = body[k];
  }
  for (const k of ["timeLimitMinutes", "opensAt", "closesAt"] as const) {
    if (body[k] === null) unset[k] = 1;
    else if (body[k] !== undefined) set[k] = body[k];
  }
  if (body.questions) set.questions = toStoredQuestions(body.questions);
  if (body.closesAt !== undefined) unset.reminderSentAt = 1; // a new closing time deserves a new reminder
  return { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) };
}

/**
 * Checks pasted JSON (for example from the AI prompt) and returns the clean quiz, or the exact
 * problems with their paths so the admin can fix them. Nothing is saved.
 */
adminQuizzesRouter.post("/quizzes/parse", (req, res) => {
  const { json } = parseJsonSchema.parse(req.body);
  // AI answers often arrive wrapped in a ```json fence
  const text = json.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw badRequest(`That isn't valid JSON: ${(err as Error).message}`, "INVALID_JSON");
  }
  // Be forgiving about a bare array of questions
  if (Array.isArray(data)) data = { title: "Untitled quiz", questions: data };
  const result = importQuizSchema.safeParse(data);
  if (!result.success) throw new ZodError(result.error.issues);
  res.json(result.data);
});

adminQuizzesRouter.get("/cohorts/:id/quizzes", async (req, res) => {
  const cohort = oid(req.params.id, "Cohort");
  const quizzes = await Quiz.find({ cohort }).sort({ createdAt: -1 });
  const counts = await QuizAttempt.aggregate([
    { $match: { quiz: { $in: quizzes.map((q) => q._id) }, status: "submitted" } },
    { $group: { _id: "$quiz", attempts: { $sum: 1 }, students: { $addToSet: "$user" } } },
  ]);
  const by = new Map(counts.map((c) => [String(c._id), c]));
  res.json({
    items: quizzes.map((q) => ({
      id: q.id,
      title: q.title,
      published: q.published,
      questions: q.questions.length,
      opensAt: q.opensAt,
      closesAt: q.closesAt,
      timeLimitMinutes: q.timeLimitMinutes,
      attempts: by.get(q.id)?.attempts ?? 0,
      students: by.get(q.id)?.students.length ?? 0,
    })),
  });
});

adminQuizzesRouter.post("/cohorts/:id/quizzes", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  if (!(await Cohort.exists({ _id: cohortId }))) throw notFound("Cohort not found");
  const body = createQuizSchema.parse(req.body);
  const quiz = await Quiz.create({
    cohort: cohortId,
    title: body.title,
    description: body.description,
    questions: toStoredQuestions(body.questions),
    published: body.published ?? false,
    timeLimitMinutes: body.timeLimitMinutes ?? undefined,
    opensAt: body.opensAt ?? undefined,
    closesAt: body.closesAt ?? undefined,
    attemptsAllowed: body.attemptsAllowed ?? 1,
    showAnswers: body.showAnswers ?? "after_submit",
    createdBy: req.auth!.userId,
  });
  if (quiz.published) await announceQuiz(quiz);
  res.status(201).json(adminView(quiz));
});

/** Told once, the first time a quiz goes live (the dedupe key stops a publish/unpublish/publish loop from nagging). */
const announceQuiz = async (quiz: InstanceType<typeof Quiz>) =>
  notify(await cohortMemberIds(quiz.cohort), {
    category: "quizzes",
    title: `New quiz: ${quiz.title}`,
    body: quiz.closesAt ? "Open the cohort page to take it before it closes." : "Open the cohort page to take it.",
    url: `/cohorts/${quiz.cohort}`,
    dedupeKey: `quiz:${quiz.id}`,
  });

const loadQuiz = async (id: unknown) => {
  const quiz = await Quiz.findById(oid(id, "Quiz"));
  if (!quiz) throw notFound("Quiz not found");
  return quiz;
};

adminQuizzesRouter.get("/quizzes/:qid", async (req, res) => {
  const quiz = await loadQuiz(req.params.qid);
  res.json(adminView(quiz, await QuizAttempt.countDocuments({ quiz: quiz._id })));
});

adminQuizzesRouter.patch("/quizzes/:qid", async (req, res) => {
  const quiz = await loadQuiz(req.params.qid);
  const body = updateQuizSchema.parse(req.body);
  const attempts = await QuizAttempt.countDocuments({ quiz: quiz._id });
  if (body.questions && attempts) {
    throw conflict("Students have already taken this quiz, so its questions can't be changed. Settings still can.", "QUIZ_HAS_ATTEMPTS");
  }
  // Check the open/close pair against what is saved when only one side is being changed
  const opensAt = body.opensAt === undefined ? quiz.opensAt : body.opensAt;
  const closesAt = body.closesAt === undefined ? quiz.closesAt : body.closesAt;
  if (opensAt && closesAt && closesAt <= opensAt) throw badRequest("Closing time must be after opening time", "VALIDATION_ERROR");
  if (body.published && !(body.questions?.length ?? quiz.questions.length)) throw badRequest("Add questions before publishing", "NO_QUESTIONS");

  const wasPublished = quiz.published;
  const updated = await Quiz.findByIdAndUpdate(quiz._id, settingsUpdate(body), { returnDocument: "after" });
  if (updated?.published && !wasPublished) await announceQuiz(updated);
  res.json(adminView(updated!, attempts));
});

adminQuizzesRouter.delete("/quizzes/:qid", async (req, res) => {
  const quiz = await loadQuiz(req.params.qid);
  if (await QuizAttempt.exists({ quiz: quiz._id })) {
    throw conflict("Students have taken this quiz. Unpublish it instead of deleting it.", "QUIZ_HAS_ATTEMPTS");
  }
  await quiz.deleteOne();
  res.json({ ok: true });
});

/** One row per active member: best attempt, number of attempts, and whether they have started. */
adminQuizzesRouter.get("/quizzes/:qid/results", async (req, res) => {
  const quiz = await loadQuiz(req.params.qid);
  const [members, attempts] = await Promise.all([
    Enrollment.find({ cohort: quiz.cohort, status: { $nin: INACTIVE_ENROLLMENT } }).populate("user", "name email country"),
    QuizAttempt.find({ quiz: quiz._id }).sort({ attemptNo: 1 }),
  ]);
  const byUser = new Map<string, typeof attempts>();
  for (const a of attempts) byUser.set(String(a.user), [...(byUser.get(String(a.user)) ?? []), a]);

  const items = members.map((m) => {
    const u = m.user as unknown as { id: string; name: string; email: string; country?: string };
    const mine = byUser.get(u.id) ?? [];
    const submitted = mine.filter((a) => a.status === "submitted");
    const best = submitted.reduce<(typeof submitted)[number] | null>((b, a) => (!b || (a.score ?? 0) > (b.score ?? 0) ? a : b), null);
    return {
      user: u,
      studentId: m.studentId,
      attempts: submitted.length,
      inProgress: mine.some((a) => a.status === "in_progress"),
      bestScore: best?.score ?? null,
      total: quiz.questions.length,
      lastSubmittedAt: submitted.at(-1)?.submittedAt ?? null,
      timedOut: submitted.some((a) => a.timedOut),
    };
  });
  const scored = items.filter((i) => i.bestScore !== null);
  const average = scored.length ? scored.reduce((s, i) => s + (i.bestScore ?? 0), 0) / scored.length : null;
  res.json({
    quiz: { id: quiz.id, title: quiz.title, total: quiz.questions.length },
    summary: { students: items.length, taken: scored.length, averageScore: average },
    items,
  });
});

