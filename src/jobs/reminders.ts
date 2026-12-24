import { ClassSession } from "../models/ClassSession";
import { Quiz } from "../models/Quiz";
import { QuizAttempt } from "../models/QuizAttempt";
import { Submission } from "../models/Submission";
import { Task } from "../models/Task";
import { membersWithOwnerKey } from "../utils/owners";
import { cohortMemberIds, notify } from "../utils/notify";

/** How far ahead of a session the "starting soon" notification goes out. */
export const REMINDER_LEAD_MIN = 15;

/**
 * Notify members of every session starting within the next 15 minutes, once each.
 * Safe to call as often as you like, from several servers at once: a session is claimed
 * atomically before anyone is told.
 */
export async function runSessionReminders(now = new Date()) {
  const soon = new Date(now.getTime() + REMINDER_LEAD_MIN * 60_000);
  const due = await ClassSession.find({ startsAt: { $gt: now, $lte: soon }, reminderSentAt: null });
  let sent = 0;
  for (const s of due) {
    const claimed = await ClassSession.findOneAndUpdate({ _id: s._id, reminderSentAt: null }, { reminderSentAt: now });
    if (!claimed) continue; // someone else got it
    const mins = Math.max(1, Math.round((s.startsAt.getTime() - now.getTime()) / 60_000));
    sent += await notify(await cohortMemberIds(s.cohort), {
      category: "sessions",
      title: `${s.title} starts in ${mins} min`,
      body: s.meetUrl ? "The Join button is on the cohort page." : "Open the cohort page for details.",
      url: `/cohorts/${s.cohort}`,
      dedupeKey: `session:${s.id}`,
    });
  }
  return { sessions: due.length, notified: sent };
}

/** How far ahead of a deadline the "due soon" reminder goes out. */
export const DEADLINE_LEAD_HOURS = 24;

/** Remind people who haven't handed a task in yet, once, when its deadline is within 24 hours. */
export async function runTaskReminders(now = new Date()) {
  const soon = new Date(now.getTime() + DEADLINE_LEAD_HOURS * 3_600_000);
  const due = await Task.find({ published: true, dueAt: { $gt: now, $lte: soon }, reminderSentAt: null });
  let sent = 0;
  for (const t of due) {
    const claimed = await Task.findOneAndUpdate({ _id: t._id, reminderSentAt: null }, { reminderSentAt: now });
    if (!claimed) continue;
    const done = new Set((await Submission.find({ task: t._id }, "ownerKey")).map((s) => s.ownerKey));
    const waiting = (await membersWithOwnerKey(t.cohort, t.mode)).filter((m) => !done.has(m.ownerKey));
    const hours = Math.max(1, Math.round((t.dueAt!.getTime() - now.getTime()) / 3_600_000));
    sent += await notify(
      waiting.map((m) => m.userId),
      {
        category: "tasks",
        title: `${t.title} is due in ${hours} hour${hours === 1 ? "" : "s"}`,
        body: "You haven't submitted yet. Open the cohort page to hand it in.",
        url: `/cohorts/${t.cohort}`,
        dedupeKey: `task-due:${t.id}`,
      },
    );
  }
  return { tasks: due.length, notified: sent };
}

/**
 * Remind people who haven't taken a quiz yet, once, when it closes within 24 hours.
 * Anyone with a submitted attempt is left alone.
 */
export async function runQuizReminders(now = new Date()) {
  const soon = new Date(now.getTime() + DEADLINE_LEAD_HOURS * 3_600_000);
  const due = await Quiz.find({ published: true, closesAt: { $gt: now, $lte: soon }, reminderSentAt: null });
  let sent = 0;
  for (const q of due) {
    const claimed = await Quiz.findOneAndUpdate({ _id: q._id, reminderSentAt: null }, { reminderSentAt: now });
    if (!claimed) continue;
    const taken = new Set((await QuizAttempt.find({ quiz: q._id, status: "submitted" }, "user")).map((a) => String(a.user)));
    const waiting = (await cohortMemberIds(q.cohort)).filter((id) => !taken.has(id));
    const hours = Math.max(1, Math.round((q.closesAt!.getTime() - now.getTime()) / 3_600_000));
    sent += await notify(waiting, {
      category: "quizClosing",
      title: `${q.title} closes in ${hours} hour${hours === 1 ? "" : "s"}`,
      body: "You haven't taken it yet. Open the cohort page to start.",
      url: `/cohorts/${q.cohort}`,
      dedupeKey: `quiz-closing:${q.id}:${q.closesAt!.getTime()}`,
    });
  }
  return { quizzes: due.length, notified: sent };
}

/** Everything the scheduler does, in one call (the outside-scheduler endpoint uses this too). */
export async function runAllJobs(now = new Date()) {
  return { sessions: await runSessionReminders(now), tasks: await runTaskReminders(now), quizzes: await runQuizReminders(now) };
}

/** What the health check reports about the reminder loop. */
export const jobStatus: { started: boolean; lastRunAt: Date | null; lastError: string | null } = {
  started: false,
  lastRunAt: null,
  lastError: null,
};
/** The loop ticks every minute; this long without a tick means it has stopped. */
export const JOB_STALE_MS = 3 * 60_000;
export const jobsHealthy = (now = Date.now()) =>
  !jobStatus.started || (!!jobStatus.lastRunAt && now - jobStatus.lastRunAt.getTime() < JOB_STALE_MS);

/** Runs the reminder check every minute inside the server process. */
export function startJobs() {
  jobStatus.started = true;
  const tick = () =>
    runAllJobs()
      .then(() => {
        jobStatus.lastRunAt = new Date();
        jobStatus.lastError = null;
      })
      .catch((err) => {
        jobStatus.lastError = String(err?.message ?? err);
        console.error("reminder job failed", err);
      });
  void tick();
  setInterval(tick, 60_000).unref();
}
