import { adminBlogRouter } from "../blog/blog.routes";
import { adminNotificationsRouter } from "../notifications/notifications.routes";
import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { authenticate, requireAdmin } from "../../middleware/auth";
import { Application } from "../../models/Application";
import { Attendance } from "../../models/Attendance";
import { AuthSession } from "../../models/AuthSession";
import { ClassSession } from "../../models/ClassSession";
import { Cohort } from "../../models/Cohort";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { LOGIN_EVENT_TYPES, LoginEvent } from "../../models/LoginEvent";
import { Team } from "../../models/Team";
import { User } from "../../models/User";
import { badRequest, conflict, notFound } from "../../utils/httpError";
import { escapeRegex, oid, pageSchema, slugify } from "../../utils/misc";
import { createEnrollment } from "../../utils/enroll";
import { cohortMemberIds, notify } from "../../utils/notify";
import { generateInviteCode, generateTempPassword } from "../../utils/tokens";
import { adminProjectsRouter } from "../projects/projects.admin.routes";
import { adminQuizzesRouter } from "../quizzes/quizzes.admin.routes";
import { adminApplicationsRouter } from "../applications/applications.admin.routes";
import { logEvent, revokeAllSessions, revokeSession } from "../auth/auth.service";

export const adminRouter = Router();
adminRouter.use(authenticate, requireAdmin);
adminRouter.use(adminApplicationsRouter);
adminRouter.use(adminQuizzesRouter);
adminRouter.use(adminProjectsRouter);
adminRouter.use(adminNotificationsRouter);
adminRouter.use(adminBlogRouter);

const optionalDate = z.coerce.date().optional();
const url = z.url().optional().or(z.literal("").transform(() => undefined));

// ------------------------------------------------------------------ stats
adminRouter.get("/stats", async (_req, res) => {
  const [users, students, cohorts, pendingApplications, activeSessions, byCountry, recent] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ role: "student" }),
    Cohort.countDocuments(),
    Application.countDocuments({ status: "pending" }),
    AuthSession.countDocuments({ revokedAt: null, expiresAt: { $gt: new Date() } }),
    User.aggregate([
      { $match: { country: { $exists: true, $ne: null } } },
      { $group: { _id: "$country", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $project: { _id: 0, country: "$_id", count: 1 } },
    ]),
    LoginEvent.find().sort({ createdAt: -1 }).limit(10).populate("user", "name email").populate("actor", "name"),
  ]);
  res.json({ users, students, cohorts, pendingApplications, activeSessions, byCountry, recentEvents: recent });
});

// Full login and security log, newest first, loaded a page at a time. `before` is the `nextBefore` of the previous page
// (time + id, so events logged in the same millisecond are neither skipped nor repeated).
adminRouter.get("/login-events", async (req, res) => {
  const q = z
    .object({
      before: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      type: z.enum(LOGIN_EVENT_TYPES).optional(),
    })
    .parse(req.query);
  const filter: Record<string, unknown> = {};
  if (q.before) {
    const [iso, id] = q.before.split("_");
    const at = new Date(iso);
    if (Number.isNaN(at.getTime()) || !id) throw badRequest("Invalid cursor");
    filter.$or = [{ createdAt: { $lt: at } }, { createdAt: at, _id: { $lt: oid(id, "Cursor") } }];
  }
  if (q.type) filter.type = q.type;
  const items = await LoginEvent.find(filter).sort({ createdAt: -1, _id: -1 }).limit(q.limit + 1).populate("user", "name email").populate("actor", "name");
  const more = items.length > q.limit;
  const page = more ? items.slice(0, q.limit) : items;
  const last = page[page.length - 1];
  res.json({ items: page, nextBefore: more && last ? `${last.createdAt.toISOString()}_${last.id}` : null });
});

// ---------------------------------------------------------------- cohorts
const sprintSchema = z.object({
  name: z.string().trim().min(1),
  startsAt: optionalDate,
  endsAt: optionalDate,
});

const cohortSchema = z.object({
  name: z.string().trim().min(3).max(120),
  slug: z.string().trim().optional(),
  description: z.string().trim().max(1000).optional(),
  status: z.enum(["draft", "active", "completed"]).optional(),
  startDate: optionalDate,
  endDate: optionalDate,
  sprints: z.array(sprintSchema).optional(),
});

adminRouter.get("/cohorts", async (_req, res) => {
  const cohorts = await Cohort.find().sort({ createdAt: -1 });
  const counts = await Enrollment.aggregate([
    { $match: { status: { $nin: INACTIVE_ENROLLMENT } } },
    { $group: { _id: "$cohort", members: { $sum: 1 } } },
  ]);
  const countBy = new Map(counts.map((c) => [String(c._id), c.members as number]));
  const pending = await Application.aggregate([
    { $match: { status: "pending" } },
    { $group: { _id: "$cohort", count: { $sum: 1 } } },
  ]);
  const pendingBy = new Map(pending.map((p) => [String(p._id), p.count as number]));
  res.json({
    items: cohorts.map((c) => ({
      ...c.toJSON(),
      members: countBy.get(c.id) ?? 0,
      pendingApplications: pendingBy.get(c.id) ?? 0,
    })),
  });
});

adminRouter.post("/cohorts", async (req, res) => {
  const body = cohortSchema.parse(req.body);
  const slug = slugify(body.slug || body.name);
  if (!slug) throw badRequest("Could not build a slug from that name");
  if (await Cohort.exists({ slug })) throw conflict("A cohort with this slug already exists", "SLUG_TAKEN");
  const cohort = await Cohort.create({
    ...body,
    slug,
    invite: { code: generateInviteCode(), enabled: false },
  });
  res.status(201).json(cohort);
});

adminRouter.get("/cohorts/:id", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const cohort = await Cohort.findById(id);
  if (!cohort) throw notFound("Cohort not found");
  const [teams, sessions, members] = await Promise.all([
    Team.find({ cohort: id }).sort({ name: 1 }),
    ClassSession.find({ cohort: id }).sort({ startsAt: 1 }),
    Enrollment.countDocuments({ cohort: id, status: { $nin: INACTIVE_ENROLLMENT } }),
  ]);
  res.json({ cohort, teams, sessions, members });
});

adminRouter.patch("/cohorts/:id", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const { slug: _ignored, ...body } = cohortSchema.partial().parse(req.body);
  const cohort = await Cohort.findByIdAndUpdate(id, body, { returnDocument: "after" });
  if (!cohort) throw notFound("Cohort not found");
  res.json(cohort);
});

adminRouter.put("/cohorts/:id/invite", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const body = z
    .object({
      enabled: z.boolean().optional(),
      regenerate: z.boolean().optional(),
      expiresAt: z.coerce.date().nullable().optional(),
    })
    .parse(req.body);
  const cohort = await Cohort.findById(id);
  if (!cohort) throw notFound("Cohort not found");
  if (body.regenerate || !cohort.invite?.code) cohort.set("invite.code", generateInviteCode());
  if (body.enabled !== undefined) cohort.set("invite.enabled", body.enabled);
  if (body.expiresAt !== undefined) cohort.set("invite.expiresAt", body.expiresAt ?? undefined);
  await cohort.save();
  res.json(cohort.invite);
});

// ---------------------------------------------------------------- members
adminRouter.get("/cohorts/:id/members", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const members = await Enrollment.find({ cohort: id })
    .populate("user", "name email country role status lastLoginAt")
    .populate("team", "name project")
    .sort({ createdAt: 1 });
  res.json({ items: members });
});

adminRouter.patch("/cohorts/:id/members/:userId", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const userId = oid(req.params.userId, "Member");
  const body = z
    .object({
      team: z.string().nullable().optional(),
      status: z.enum(["active", "completed", "withdrawn"]).optional(),
    })
    .parse(req.body);
  const current = await Enrollment.findOne({ cohort: id, user: userId }).select("status");
  if (current?.status === "removed") throw badRequest("Restore this member before changing them", "MEMBER_REMOVED");
  if (body.team) {
    const team = await Team.findOne({ _id: oid(body.team, "Team"), cohort: id });
    if (!team) throw badRequest("That team does not belong to this cohort");
  }
  const enrollment = await Enrollment.findOneAndUpdate({ cohort: id, user: userId }, body, { returnDocument: "after" });
  if (!enrollment) throw notFound("Member not found in this cohort");
  res.json(enrollment);
});

const reasonSchema = z.object({ reason: z.string().trim().min(3, "Please give a reason").max(500) });

/** Take someone out of a cohort. Their account, other cohorts and history are untouched. */
adminRouter.post("/cohorts/:id/members/:userId/remove", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const userId = oid(req.params.userId, "Member");
  const { reason } = reasonSchema.parse(req.body);
  const enrollment = await Enrollment.findOneAndUpdate(
    { cohort: id, user: userId },
    { status: "removed", removedReason: reason, removedAt: new Date(), removedBy: req.auth!.userId, team: null },
    { returnDocument: "after" },
  );
  if (!enrollment) throw notFound("Member not found in this cohort");
  res.json(enrollment);
});

adminRouter.post("/cohorts/:id/members/:userId/restore", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const userId = oid(req.params.userId, "Member");
  const enrollment = await Enrollment.findOneAndUpdate(
    { cohort: id, user: userId, status: "removed" },
    { status: "active", $unset: { removedReason: 1, removedAt: 1, removedBy: 1 } },
    { returnDocument: "after" },
  );
  if (!enrollment) throw notFound("This member is not removed");
  res.json(enrollment);
});

// ------------------------------------------------------------------ teams
const teamSchema = z.object({
  name: z.string().trim().min(2).max(80),
  project: z.string().trim().max(120).optional(),
});

adminRouter.post("/cohorts/:id/teams", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  if (!(await Cohort.exists({ _id: id }))) throw notFound("Cohort not found");
  const team = await Team.create({ ...teamSchema.parse(req.body), cohort: id });
  res.status(201).json(team);
});

adminRouter.patch("/teams/:teamId", async (req, res) => {
  const team = await Team.findByIdAndUpdate(oid(req.params.teamId, "Team"), teamSchema.partial().parse(req.body), {
    new: true,
  });
  if (!team) throw notFound("Team not found");
  res.json(team);
});

adminRouter.delete("/teams/:teamId", async (req, res) => {
  const id = oid(req.params.teamId, "Team");
  const team = await Team.findByIdAndDelete(id);
  if (!team) throw notFound("Team not found");
  await Enrollment.updateMany({ team: id }, { team: null });
  res.json({ ok: true });
});

// --------------------------------------------------------- class sessions
const classSessionSchema = z
  .object({
    title: z.string().trim().min(2).max(140),
    kind: z.enum(["live", "team"]).default("live"),
    sprint: z.string().trim().optional(),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
    meetUrl: url,
    recordingUrl: url,
    notes: z.string().trim().max(2000).optional(),
  })
  .refine((s) => s.endsAt > s.startsAt, { message: "endsAt must be after startsAt", path: ["endsAt"] });

adminRouter.post("/cohorts/:id/sessions", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  if (!(await Cohort.exists({ _id: id }))) throw notFound("Cohort not found");
  const session = await ClassSession.create({ ...classSessionSchema.parse(req.body), cohort: id });
  await notify(await cohortMemberIds(id), {
    category: "schedule",
    title: `New session: ${session.title}`,
    body: "It's on your cohort page, with the time in your own timezone.",
    url: `/cohorts/${id}`,
    dedupeKey: `session-new:${session.id}`,
  });
  res.status(201).json(session);
});

adminRouter.patch("/class-sessions/:sid", async (req, res) => {
  const id = oid(req.params.sid, "Session");
  const existing = await ClassSession.findById(id);
  if (!existing) throw notFound("Session not found");
  const merged = classSessionSchema.parse({ ...existing.toJSON(), ...req.body });
  const moved = merged.startsAt.getTime() !== existing.startsAt.getTime();
  existing.set(merged);
  if (moved) existing.reminderSentAt = undefined; // the "starting soon" reminder is owed again for the new time
  await existing.save();
  if (moved) {
    await notify(await cohortMemberIds(existing.cohort), {
      category: "schedule",
      title: `Session moved: ${existing.title}`,
      body: "The time has changed. Check your cohort page.",
      url: `/cohorts/${existing.cohort}`,
      dedupeKey: `session-moved:${existing.id}:${existing.startsAt.getTime()}`,
    });
  }
  res.json(existing);
});

adminRouter.delete("/class-sessions/:sid", async (req, res) => {
  const id = oid(req.params.sid, "Session");
  const session = await ClassSession.findByIdAndDelete(id);
  if (!session) throw notFound("Session not found");
  await Attendance.deleteMany({ session: id });
  res.json({ ok: true });
});

// Roster for a session: every active member with their mark (or null if unmarked)
adminRouter.get("/class-sessions/:sid/attendance", async (req, res) => {
  const id = oid(req.params.sid, "Session");
  const session = await ClassSession.findById(id);
  if (!session) throw notFound("Session not found");
  const [members, marks] = await Promise.all([
    Enrollment.find({ cohort: session.cohort, status: { $nin: INACTIVE_ENROLLMENT } }).populate(
      "user",
      "name email country",
    ),
    Attendance.find({ session: id }),
  ]);
  const markBy = new Map(marks.map((m) => [String(m.user), m]));
  const items = members.map((m) => {
    const u = m.user as unknown as { id: string; name: string; email: string; country?: string };
    const mark = markBy.get(u.id);
    return { user: u, status: mark?.status ?? null, source: mark?.source ?? null, joinedAt: mark?.joinedAt ?? null };
  });
  res.json({ session, items });
});

adminRouter.put("/class-sessions/:sid/attendance", async (req, res) => {
  const id = oid(req.params.sid, "Session");
  const session = await ClassSession.findById(id);
  if (!session) throw notFound("Session not found");
  const { records } = z
    .object({
      records: z
        .array(
          z.object({
            userId: z.string(),
            status: z.enum(["present", "late", "absent", "excused"]),
          }),
        )
        .min(1)
        .max(500),
    })
    .parse(req.body);

  const userIds = records.map((r) => oid(r.userId, "User"));
  const enrolled = await Enrollment.find({ cohort: session.cohort, user: { $in: userIds } }).select("user");
  const enrolledIds = new Set(enrolled.map((e) => String(e.user)));
  const stranger = userIds.find((u) => !enrolledIds.has(u));
  if (stranger) throw badRequest("Some users are not members of this cohort", "NOT_A_MEMBER");

  await Attendance.bulkWrite(
    records.map((r) => ({
      updateOne: {
        filter: { session: session._id, user: r.userId },
        update: { $set: { status: r.status, markedBy: req.auth!.userId, source: "manual" } },
        upsert: true,
      },
    })),
  );
  res.json({ ok: true, saved: records.length });
});

// ------------------------------------------------------------------ users
adminRouter.get("/users", async (req, res) => {
  const { page, limit } = pageSchema.parse(req.query);
  const q = z
    .object({
      q: z.string().trim().optional(),
      role: z.enum(["admin", "student"]).optional(),
      status: z.enum(["active", "suspended"]).optional(),
      country: z.string().trim().optional(),
      cohort: z.string().optional(),
    })
    .parse(req.query);

  const filter: Record<string, unknown> = {};
  if (q.role) filter.role = q.role;
  if (q.status) filter.status = q.status;
  if (q.country) filter.country = new RegExp(`^${escapeRegex(q.country)}$`, "i");
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), "i");
    filter.$or = [{ name: rx }, { email: rx }];
  }
  if (q.cohort) {
    const ids = await Enrollment.distinct("user", { cohort: oid(q.cohort, "Cohort") });
    filter._id = { $in: ids };
  }

  const [items, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
  ]);
  res.json({ items, total, page, limit });
});

adminRouter.post("/users", async (req, res) => {
  const body = z
    .object({
      name: z.string().trim().min(2).max(100),
      email: z.string().trim().toLowerCase().pipe(z.email()),
      country: z.string().trim().max(80).optional(),
      role: z.enum(["admin", "student"]).default("student"),
      cohortId: z.string().optional(),
    })
    .parse(req.body);
  if (await User.exists({ email: body.email })) throw conflict("Email already in use", "EMAIL_TAKEN");
  if (body.cohortId && !(await Cohort.exists({ _id: oid(body.cohortId, "Cohort") }))) {
    throw notFound("Cohort not found");
  }
  const tempPassword = generateTempPassword();
  const user = await User.create({
    name: body.name,
    email: body.email,
    country: body.country,
    role: body.role,
    passwordHash: await bcrypt.hash(tempPassword, 10),
    mustChangePassword: true,
  });
  if (body.cohortId) await createEnrollment(user._id, body.cohortId);
  // Shown once so the admin can pass it on. It is not stored in plain text.
  res.status(201).json({ user, tempPassword });
});

adminRouter.get("/users/:id", async (req, res) => {
  const id = oid(req.params.id, "User");
  const user = await User.findById(id);
  if (!user) throw notFound("User not found");
  const [enrollments, sessions, events] = await Promise.all([
    Enrollment.find({ user: id }).populate("cohort", "name slug status").populate("team", "name project"),
    AuthSession.find({ user: id }).select("-refreshHash -prevRefreshHash").sort({ lastUsedAt: -1 }).limit(50),
    LoginEvent.find({ user: id }).sort({ createdAt: -1 }).limit(100).populate("actor", "name"),
  ]);
  const now = new Date();
  res.json({
    user,
    enrollments,
    sessions: sessions.map((s) => ({
      ...s.toJSON(),
      active: !s.revokedAt && s.expiresAt > now,
    })),
    events,
  });
});

adminRouter.patch("/users/:id", async (req, res) => {
  const id = oid(req.params.id, "User");
  const body = z
    .object({
      name: z.string().trim().min(2).max(100).optional(),
      country: z.string().trim().max(80).optional(),
      role: z.enum(["admin", "student"]).optional(),
      status: z.enum(["active", "suspended"]).optional(),
      reason: z.string().trim().min(3, "Please give a reason").max(500).optional(),
    })
    .refine((b) => b.status !== "suspended" || !!b.reason, {
      message: "A reason is required to suspend an account",
      path: ["reason"],
    })
    .parse(req.body);
  const { reason, ...fields } = body;
  if (id === req.auth!.userId && (body.role === "student" || body.status === "suspended")) {
    throw badRequest("You cannot demote or suspend your own account", "SELF_CHANGE");
  }
  const update: Record<string, unknown> = { ...fields };
  if (body.status === "suspended") {
    Object.assign(update, { suspendedReason: reason, suspendedAt: new Date(), suspendedBy: req.auth!.userId });
  } else if (body.status === "active") {
    update.$unset = { suspendedReason: 1, suspendedAt: 1, suspendedBy: 1 };
  }
  const user = await User.findByIdAndUpdate(id, update, { returnDocument: "after" });
  if (!user) throw notFound("User not found");
  if (body.status === "suspended") {
    await logEvent(req, { type: "account_suspended", user: user._id, actor: req.auth!.userId, reason });
    await revokeAllSessions(id, "account_suspended", req, { actorId: req.auth!.userId });
  }
  res.json(user);
});

adminRouter.post("/users/:id/revoke-sessions", async (req, res) => {
  const id = oid(req.params.id, "User");
  if (!(await User.exists({ _id: id }))) throw notFound("User not found");
  const revoked = await revokeAllSessions(id, "revoked_by_admin", req, { actorId: req.auth!.userId });
  res.json({ ok: true, revoked });
});

adminRouter.delete("/users/:id/sessions/:sid", async (req, res) => {
  const id = oid(req.params.id, "User");
  const sid = oid(req.params.sid, "Session");
  if (!(await AuthSession.exists({ _id: sid, user: id }))) throw notFound("Session not found");
  await revokeSession(sid, "revoked_by_admin", req, req.auth!.userId);
  res.json({ ok: true });
});

adminRouter.post("/users/:id/reset-password", async (req, res) => {
  const id = oid(req.params.id, "User");
  const user = await User.findById(id);
  if (!user) throw notFound("User not found");
  const tempPassword = generateTempPassword();
  user.passwordHash = await bcrypt.hash(tempPassword, 10);
  user.mustChangePassword = true;
  await user.save();
  await logEvent(req, { type: "password_reset", user: user._id, actor: req.auth!.userId });
  await revokeAllSessions(id, "password_reset", req, { actorId: req.auth!.userId });
  res.json({ ok: true, tempPassword });
});
