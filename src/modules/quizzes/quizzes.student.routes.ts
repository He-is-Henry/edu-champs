import { Router } from "express";
import { authenticate } from "../../middleware/auth";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Quiz } from "../../models/Quiz";
import { QuizAttempt } from "../../models/QuizAttempt";
import { badRequest, forbidden, notFound } from "../../utils/httpError";
import { oid } from "../../utils/misc";
import { submitSchema } from "./quizzes.schemas";

export const quizzesRouter = Router();
quizzesRouter.use(authenticate);

type QuizDoc = InstanceType<typeof Quiz>;
type AttemptDoc = InstanceType<typeof QuizAttempt>;

/** A little slack so a slow connection at the last second doesn't cost someone their score. */
const GRACE_MS = 60_000;

const availability = (q: QuizDoc, now = new Date()) =>
  q.opensAt && now < q.opensAt ? "upcoming" : q.closesAt && now > q.closesAt ? "closed" : "open";

const deadline = (q: QuizDoc, a: AttemptDoc) =>
  q.timeLimitMinutes ? new Date(a.startedAt.getTime() + q.timeLimitMinutes * 60_000) : null;

/** Only members of the quiz's cohort may see it, and only once it is published. Admins use the admin routes. */
async function loadForStudent(req: { auth?: { userId: string } }, quizId: unknown) {
  const quiz = await Quiz.findById(oid(quizId, "Quiz"));
  if (!quiz || !quiz.published) throw notFound("Quiz not found");
  const member = await Enrollment.exists({ user: req.auth!.userId, cohort: quiz.cohort, status: { $nin: INACTIVE_ENROLLMENT } });
  if (!member) throw forbidden("You are not enrolled in this cohort");
  return quiz;
}

function grade(quiz: QuizDoc, answers: Record<string, number>) {
  const score = quiz.questions.filter((q) => answers[q.id] === q.answerIndex).length;
  return { score, total: quiz.questions.length };
}

/** Correct answers are shown according to the quiz's setting. */
function resultView(quiz: QuizDoc, attempt: AttemptDoc, now = new Date()) {
  const mode = quiz.showAnswers;
  const visible = mode === "after_submit" || (mode === "after_close" && !!quiz.closesAt && now >= quiz.closesAt);
  const answers = Object.fromEntries(attempt.answers ?? []);
  return {
    attemptId: attempt.id,
    quizId: quiz.id,
    title: quiz.title,
    attemptNo: attempt.attemptNo,
    score: attempt.score ?? 0,
    total: attempt.total ?? quiz.questions.length,
    submittedAt: attempt.submittedAt,
    timedOut: attempt.timedOut,
    answersVisible: visible,
    answersVisibleAt: mode === "after_close" && !visible ? quiz.closesAt : null,
    review: visible
      ? quiz.questions.map((q) => ({
          id: q.id,
          question: q.question,
          options: q.options,
          yourAnswer: answers[q.id] ?? null,
          correctIndex: q.answerIndex,
          explanation: q.explanation,
        }))
      : null,
  };
}

async function finish(quiz: QuizDoc, attempt: AttemptDoc, answers: Record<string, number>, now = new Date()) {
  // Only keep answers for real questions with a real option
  const clean: Record<string, number> = {};
  for (const q of quiz.questions) {
    const a = answers[q.id];
    if (Number.isInteger(a) && a >= 0 && a < q.options.length) clean[q.id] = a;
  }
  const limit = deadline(quiz, attempt);
  const { score, total } = grade(quiz, clean);
  attempt.set({
    status: "submitted",
    submittedAt: now,
    answers: clean,
    score,
    total,
    timedOut: !!limit && now.getTime() > limit.getTime() + GRACE_MS,
  });
  await attempt.save();
  return attempt;
}

/** Quizzes in a cohort, with my progress on each. */
quizzesRouter.get("/", async (req, res) => {
  const cohort = oid(req.query.cohort, "Cohort");
  if (!(await Enrollment.exists({ user: req.auth!.userId, cohort, status: { $nin: INACTIVE_ENROLLMENT } }))) {
    throw forbidden("You are not enrolled in this cohort");
  }
  const quizzes = await Quiz.find({ cohort, published: true }).sort({ createdAt: 1 });
  const attempts = await QuizAttempt.find({ user: req.auth!.userId, quiz: { $in: quizzes.map((q) => q._id) } }).sort({ attemptNo: 1 });
  res.json({
    items: quizzes.map((q) => {
      const mine = attempts.filter((a) => a.quiz.equals(q._id));
      const submitted = mine.filter((a) => a.status === "submitted");
      const best = submitted.reduce<AttemptDoc | null>((b, a) => (!b || (a.score ?? 0) > (b.score ?? 0) ? a : b), null);
      const open = mine.find((a) => a.status === "in_progress");
      return {
        id: q.id,
        title: q.title,
        description: q.description,
        questions: q.questions.length,
        timeLimitMinutes: q.timeLimitMinutes,
        opensAt: q.opensAt,
        closesAt: q.closesAt,
        attemptsAllowed: q.attemptsAllowed,
        availability: availability(q),
        attemptsUsed: mine.length,
        best: best ? { score: best.score, total: best.total, attemptId: best.id } : null,
        inProgress: !!open,
        lastAttemptId: submitted.at(-1)?.id ?? null,
      };
    }),
  });
});

/** Begin (or resume) an attempt. The questions come back without their answers. */
quizzesRouter.post("/:qid/start", async (req, res) => {
  const quiz = await loadForStudent(req, req.params.qid);
  const status = availability(quiz);
  if (status === "upcoming") throw forbidden("This quiz hasn't opened yet.", "QUIZ_NOT_OPEN");
  if (status === "closed") throw forbidden("This quiz has closed.", "QUIZ_CLOSED");

  let attempt = await QuizAttempt.findOne({ quiz: quiz._id, user: req.auth!.userId, status: "in_progress" });
  if (attempt) {
    const limit = deadline(quiz, attempt);
    // The student walked away and the time ran out: close it out with what was saved, then fall through
    if (limit && Date.now() > limit.getTime() + GRACE_MS) {
      await finish(quiz, attempt, Object.fromEntries(attempt.answers ?? []));
      attempt = null;
    }
  }
  if (!attempt) {
    const used = await QuizAttempt.countDocuments({ quiz: quiz._id, user: req.auth!.userId });
    if (used >= quiz.attemptsAllowed) throw forbidden("You have used all your attempts for this quiz.", "NO_ATTEMPTS_LEFT");
    try {
      attempt = await QuizAttempt.create({ quiz: quiz._id, user: req.auth!.userId, attemptNo: used + 1 });
    } catch (err) {
      // Two quick clicks: the other request created it
      if ((err as { code?: number }).code !== 11000) throw err;
      attempt = await QuizAttempt.findOne({ quiz: quiz._id, user: req.auth!.userId, status: "in_progress" });
      if (!attempt) throw badRequest("Please try again", "RETRY");
    }
  }
  res.json({
    attemptId: attempt.id,
    startedAt: attempt.startedAt,
    deadline: deadline(quiz, attempt),
    title: quiz.title,
    description: quiz.description,
    questions: quiz.questions.map((q) => ({ id: q.id, question: q.question, options: q.options })),
    answers: Object.fromEntries(attempt.answers ?? []),
  });
});

/** Save answers without submitting, so a refresh doesn't lose progress. */
quizzesRouter.put("/attempts/:aid/answers", async (req, res) => {
  const { answers } = submitSchema.parse(req.body);
  const attempt = await QuizAttempt.findOne({ _id: oid(req.params.aid, "Attempt"), user: req.auth!.userId });
  if (!attempt) throw notFound("Attempt not found");
  if (attempt.status !== "in_progress") throw badRequest("This attempt has already been submitted", "ALREADY_SUBMITTED");
  attempt.set("answers", answers);
  await attempt.save();
  res.json({ ok: true });
});

/** Submitting twice just returns the first result. */
quizzesRouter.post("/attempts/:aid/submit", async (req, res) => {
  const { answers } = submitSchema.parse(req.body);
  const attempt = await QuizAttempt.findOne({ _id: oid(req.params.aid, "Attempt"), user: req.auth!.userId });
  if (!attempt) throw notFound("Attempt not found");
  const quiz = await Quiz.findById(attempt.quiz);
  if (!quiz) throw notFound("Quiz not found");
  if (attempt.status === "in_progress") await finish(quiz, attempt, answers);
  res.json(resultView(quiz, attempt));
});

quizzesRouter.get("/attempts/:aid", async (req, res) => {
  const attempt = await QuizAttempt.findOne({ _id: oid(req.params.aid, "Attempt"), user: req.auth!.userId });
  if (!attempt || attempt.status !== "submitted") throw notFound("Result not found");
  const quiz = await Quiz.findById(attempt.quiz);
  if (!quiz) throw notFound("Quiz not found");
  res.json(resultView(quiz, attempt));
});
