import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { authenticate } from "../../middleware/auth";
import { runAllJobs } from "../../jobs/reminders";
import { NOTIFY_CATEGORIES, Notification } from "../../models/Notification";
import { PushSubscription } from "../../models/PushSubscription";
import { User } from "../../models/User";
import { forbidden, notFound } from "../../utils/httpError";
import { Cohort } from "../../models/Cohort";
import { cohortMemberIds, notify, pushConfigured } from "../../utils/notify";
import { oid } from "../../utils/misc";

export const notificationsRouter = Router();

/**
 * For hosts that sleep when idle: an outside scheduler calls this every few minutes with the secret.
 * Not behind a login on purpose, and switched off unless CRON_SECRET is set.
 */
export const jobsRouter = Router();
jobsRouter.post("/reminders", async (req, res) => {
  if (!env.CRON_SECRET || req.get("x-cron-secret") !== env.CRON_SECRET) throw forbidden("Not allowed");
  res.json(await runAllJobs());
});

notificationsRouter.use(authenticate);

const prefsShape = Object.fromEntries(NOTIFY_CATEGORIES.map((c) => [c, z.boolean().optional()]));
const prefsSchema = z.object(prefsShape).strict();
const subscribeSchema = z.object({
  endpoint: z.url().max(1000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

notificationsRouter.get("/", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 30, 100);
  const user = req.auth!.userId;
  const [items, unread] = await Promise.all([
    Notification.find({ user }).sort({ createdAt: -1 }).limit(limit),
    Notification.countDocuments({ user, readAt: { $exists: false } }),
  ]);
  res.json({ items, unread });
});

/** Mark some (or, with no ids, all) as read. */
notificationsRouter.post("/read", async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.string()).max(200).optional() }).parse(req.body ?? {});
  const filter = { user: req.auth!.userId, readAt: { $exists: false }, ...(ids ? { _id: { $in: ids.map((i) => oid(i, "Notification")) } } : {}) };
  const r = await Notification.updateMany(filter, { readAt: new Date() });
  res.json({ updated: r.modifiedCount });
});

/** Whether this server can send pushes, and the public key the browser needs to subscribe. */
notificationsRouter.get("/config", (_req, res) => {
  res.json({ pushSupported: pushConfigured(), publicKey: env.VAPID_PUBLIC_KEY ?? null });
});

notificationsRouter.post("/push/subscribe", async (req, res) => {
  const body = subscribeSchema.parse(req.body);
  // The same browser may have belonged to someone else (shared computer), so the endpoint moves to whoever is logged in now
  await PushSubscription.findOneAndUpdate(
    { endpoint: body.endpoint },
    { user: req.auth!.userId, session: req.auth!.sessionId, p256dh: body.keys.p256dh, auth: body.keys.auth, userAgent: req.get("user-agent") },
    { upsert: true },
  );
  res.status(201).json({ ok: true });
});

notificationsRouter.post("/push/unsubscribe", async (req, res) => {
  const { endpoint } = z.object({ endpoint: z.string() }).parse(req.body);
  await PushSubscription.deleteOne({ endpoint, user: req.auth!.userId });
  res.json({ ok: true });
});

const prefsOf = (u: { notifyPrefs?: Record<string, boolean | undefined> | null }) =>
  Object.fromEntries(NOTIFY_CATEGORIES.map((c) => [c, u.notifyPrefs?.[c] !== false]));

notificationsRouter.get("/prefs", async (req, res) => {
  const user = await User.findById(req.auth!.userId, "notifyPrefs");
  if (!user) throw notFound("User not found");
  res.json({ prefs: prefsOf(user), devices: await PushSubscription.countDocuments({ user: user._id }) });
});

notificationsRouter.put("/prefs", async (req, res) => {
  const body = prefsSchema.parse(req.body);
  const set = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined).map(([k, v]) => [`notifyPrefs.${k}`, v]));
  const user = await User.findByIdAndUpdate(req.auth!.userId, Object.keys(set).length ? { $set: set } : {}, { returnDocument: "after" });
  if (!user) throw notFound("User not found");
  res.json({ prefs: prefsOf(user) });
});

/** A test message to yourself, so you can check push works on this device. Not stopped by your switches. */
notificationsRouter.post("/test", async (req, res) => {
  await notify([req.auth!.userId], {
    category: "announcements",
    title: "Test notification",
    body: "If you can read this, notifications work on this device.",
    url: "/notifications",
    force: true,
  });
  res.json({ ok: true });
});

/** Admin: a message to everyone in a cohort. Mounted inside the admin router. */
export const adminNotificationsRouter = Router();

adminNotificationsRouter.post("/cohorts/:id/announce", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  const body = z
    .object({ title: z.string().trim().min(3).max(100), body: z.string().trim().max(500).default("") })
    .parse(req.body);
  if (!(await Cohort.exists({ _id: cohortId }))) throw notFound("Cohort not found");
  const members = await cohortMemberIds(cohortId);
  const sent = await notify(members, { category: "announcements", title: body.title, body: body.body, url: `/cohorts/${cohortId}` });
  // `sent` is lower than the member count when someone switched announcements off
  res.json({ sent, members: members.length });
});
