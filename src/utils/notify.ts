import { randomUUID } from "node:crypto";
import { sendNotification, setVapidDetails } from "web-push";
import { env } from "../config/env";
import { AuthSession } from "../models/AuthSession";
import { Enrollment, INACTIVE_ENROLLMENT } from "../models/Enrollment";
import { Notification, type NotifyCategory } from "../models/Notification";
import { PushSubscription } from "../models/PushSubscription";
import { User } from "../models/User";

export interface NotifyInput {
  category: NotifyCategory;
  title: string;
  body?: string;
  /** App path opened when the notification is tapped */
  url?: string;
  /** Same key for the same person = delivered once, however many times this is called */
  dedupeKey?: string;
  /** Deliver even if the person switched this category off (used for the "send me a test" button) */
  force?: boolean;
}

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
export type PushSender = (target: PushTarget, payload: string) => Promise<void>;

export const pushConfigured = () => !!(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim());

let configured = false;
const defaultSender: PushSender = async (target, payload) => {
  if (!pushConfigured()) return;
  if (!configured) {
    setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY!, env.VAPID_PRIVATE_KEY!);
    configured = true;
  }
  await sendNotification(target, payload, { TTL: 3600, timeout: 5000 });
};

let sender: PushSender = defaultSender;
/** Tests swap this so no network call is made. */
export function setPushSender(fn: PushSender | null) {
  sender = fn ?? defaultSender;
}

async function pushTo(userIds: string[], n: Required<Pick<NotifyInput, "title" | "body" | "url" | "category">>) {
  if (!userIds.length) return;
  const all = await PushSubscription.find({ user: { $in: userIds } });
  // A device only receives pushes while the login it was set up under is still alive. Logging out (or being signed
  // out by the device limit, a password change, an admin) ends it, so a shared computer never keeps showing someone's notifications.
  const sessionIds = all.map((s) => s.session).filter(Boolean);
  const live = new Set(
    (await AuthSession.find({ _id: { $in: sessionIds }, revokedAt: null, expiresAt: { $gt: new Date() } }, "_id")).map((s) => String(s._id)),
  );
  const subs = all.filter((s) => !s.session || live.has(String(s.session))); // rows from before this existed re-attach on the next visit
  const dead = all.filter((s) => s.session && !live.has(String(s.session)));
  if (dead.length) await PushSubscription.deleteMany({ _id: { $in: dead.map((s) => s._id) } });
  const payload = JSON.stringify({ title: n.title, body: n.body, url: n.url, tag: n.category });
  await Promise.allSettled(
    subs.map(async (s) => {
      try {
        await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
      } catch (err) {
        // 404/410 mean the browser dropped this subscription for good
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await PushSubscription.deleteOne({ _id: s._id });
      }
    }),
  );
}

/**
 * Tell people something. Respects each person's switches, skips suspended accounts, never repeats
 * (see dedupeKey) and never throws: a failed notification must not break the action that caused it.
 * Returns how many people were newly notified.
 */
export async function notify(userIds: string[], input: NotifyInput): Promise<number> {
  try {
    const ids = [...new Set(userIds.map(String))];
    if (!ids.length) return 0;
    const users = await User.find({ _id: { $in: ids }, status: "active" }, "notifyPrefs");
    const wanted = users.filter((u) => input.force || u.notifyPrefs?.[input.category] !== false).map((u) => u.id as string);
    if (!wanted.length) return 0;

    const n = { category: input.category, title: input.title, body: input.body ?? "", url: input.url ?? "/dashboard" };
    const key = input.dedupeKey ?? randomUUID();
    const result = await Notification.bulkWrite(
      wanted.map((user) => ({
        updateOne: { filter: { user, dedupeKey: key }, update: { $setOnInsert: { ...n, user, dedupeKey: key } }, upsert: true },
      })),
    );
    // upsertedIds maps the position in `wanted` to the new row: those are the people who hadn't heard yet
    const fresh = Object.keys(result.upsertedIds).map((i) => wanted[Number(i)]);
    await pushTo(fresh, n);
    return fresh.length;
  } catch (err) {
    console.error("notify failed", err);
    return 0;
  }
}

/** Every active admin. */
export async function adminIds(): Promise<string[]> {
  const rows = await User.find({ role: "admin", status: "active" }, "_id");
  return rows.map((r) => String(r._id));
}

/** Everyone currently in a cohort. */
export async function cohortMemberIds(cohortId: unknown): Promise<string[]> {
  const rows = await Enrollment.find({ cohort: cohortId as string, status: { $nin: INACTIVE_ENROLLMENT } }, "user");
  return rows.map((r) => String(r.user));
}
