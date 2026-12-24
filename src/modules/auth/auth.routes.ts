import bcrypt from "bcryptjs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { env } from "../../config/env";
import { authenticate } from "../../middleware/auth";
import { AuthSession } from "../../models/AuthSession";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { LoginEvent } from "../../models/LoginEvent";
import { User } from "../../models/User";
import { badRequest, conflict, forbidden, notFound, unauthorized } from "../../utils/httpError";
import { oid } from "../../utils/misc";
import { createEnrollment } from "../../utils/enroll";
import { hashToken } from "../../utils/tokens";
import {
  changeEmailSchema,
  changePasswordSchema,
  joinSchema,
  loginSchema,
  profileSchema,
  signupSchema,
} from "./auth.schemas";
import {
  REFRESH_COOKIE,
  clearRefreshCookie,
  findJoinableCohort,
  login,
  logEvent,
  refresh,
  revokeAllSessions,
  revokeSession,
  setRefreshCookie,
  signup,
} from "./auth.service";

export const authRouter = Router();

// Brute-force protection on the endpoints that take credentials
const credentialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: () => env.NODE_ENV === "test",
  message: { error: { message: "Too many attempts. Try again later.", code: "RATE_LIMITED" } },
});

authRouter.post("/signup", credentialLimiter, async (req, res) => {
  const body = signupSchema.parse(req.body);
  const { refreshToken, ...result } = await signup(body, req);
  setRefreshCookie(res, refreshToken);
  res.status(201).json(result);
});

authRouter.post("/login", credentialLimiter, async (req, res) => {
  const body = loginSchema.parse(req.body);
  const { refreshToken, ...result } = await login(body, req);
  setRefreshCookie(res, refreshToken);
  res.json(result);
});

authRouter.post("/refresh", async (req, res) => {
  try {
    const { refreshToken, ...result } = await refresh(req.cookies?.[REFRESH_COOKIE], req);
    if (refreshToken) setRefreshCookie(res, refreshToken);
    res.json(result);
  } catch (err) {
    clearRefreshCookie(res);
    throw err;
  }
});

authRouter.post("/logout", async (req, res) => {
  const raw = req.cookies?.[REFRESH_COOKIE];
  if (raw) {
    const session = await AuthSession.findOne({ refreshHash: hashToken(raw) }).select("_id");
    if (session) await revokeSession(session.id, "logout", req);
  }
  clearRefreshCookie(res);
  res.json({ ok: true });
});

// ---- everything below needs a valid access token ----
authRouter.use(authenticate);

authRouter.get("/me", async (req, res) => {
  const user = await User.findById(req.auth!.userId);
  if (!user) throw unauthorized();
  const enrollments = await Enrollment.find({ user: user._id, status: { $nin: INACTIVE_ENROLLMENT } })
    .sort({ createdAt: -1 })
    .populate("cohort", "name slug status startDate endDate")
    .populate("team", "name project");
  res.json({ user, enrollments });
});

authRouter.patch("/me", async (req, res) => {
  const body = profileSchema.parse(req.body);
  const user = await User.findByIdAndUpdate(req.auth!.userId, body, { returnDocument: "after" });
  if (!user) throw unauthorized();
  res.json({ user });
});

authRouter.post("/change-password", async (req, res) => {
  const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);
  const user = await User.findById(req.auth!.userId).select("+passwordHash");
  if (!user || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw badRequest("Current password is incorrect", "INVALID_CREDENTIALS");
  }
  user.passwordHash = await bcrypt.hash(newPassword, 10);
  user.mustChangePassword = false;
  await user.save();
  await logEvent(req, { type: "password_changed", user: user._id, email: user.email });
  const revoked = await revokeAllSessions(user.id, "password_changed", req, {
    exceptSessionId: req.auth!.sessionId,
  });
  res.json({ ok: true, otherSessionsRevoked: revoked });
});

/**
 * Change the login email. This is the sensitive one: whoever controls the email can reset the
 * password later, so someone with brief access to an open session must not be able to swap it.
 * Hence the current password is required, other devices are signed out, and the old address is
 * kept and logged. Once email sending exists, the new address will also have to confirm.
 */
authRouter.post("/change-email", async (req, res) => {
  const { currentPassword, newEmail } = changeEmailSchema.parse(req.body);
  const user = await User.findById(req.auth!.userId).select("+passwordHash");
  if (!user || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw badRequest("Current password is incorrect", "INVALID_CREDENTIALS");
  }
  if (newEmail === user.email) throw badRequest("That is already your email", "SAME_EMAIL");
  if (await User.exists({ email: newEmail, _id: { $ne: user._id } })) {
    throw conflict("That email is already used by another account", "EMAIL_TAKEN");
  }
  const oldEmail = user.email;
  user.previousEmail = oldEmail;
  user.emailChangedAt = new Date();
  user.email = newEmail;
  await user.save();
  await logEvent(req, { type: "email_changed", user: user._id, email: newEmail, reason: `${oldEmail} -> ${newEmail}` });
  const revoked = await revokeAllSessions(user.id, "email_changed", req, { exceptSessionId: req.auth!.sessionId });
  res.json({ user, otherSessionsRevoked: revoked });
});

// Join another cohort with an invite code (existing accounts)
authRouter.post("/join", async (req, res) => {
  const { inviteCode } = joinSchema.parse(req.body);
  const cohort = await findJoinableCohort(inviteCode);
  const existing = await Enrollment.findOne({ user: req.auth!.userId, cohort: cohort._id }).select("status");
  if (existing?.status === "removed") {
    throw forbidden("You can't rejoin this cohort. Please contact an Edu-Champs admin.", "REMOVED_FROM_COHORT");
  }
  if (existing) throw badRequest("You are already in this cohort", "ALREADY_ENROLLED");
  const enrollment = await createEnrollment(req.auth!.userId, cohort._id);
  res.status(201).json({ enrollment, cohort: { id: cohort.id, name: cohort.name, slug: cohort.slug } });
});

// ---- my devices and login history ----
authRouter.get("/sessions", async (req, res) => {
  const sessions = await AuthSession.find({
    user: req.auth!.userId,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  })
    .select("-refreshHash -prevRefreshHash -rotatedAt")
    .sort({ lastUsedAt: -1 });
  res.json({
    items: sessions.map((s) => ({ ...s.toJSON(), current: s.id === req.auth!.sessionId })),
  });
});

authRouter.delete("/sessions/:id", async (req, res) => {
  const id = oid(req.params.id, "Session");
  const mine = await AuthSession.exists({ _id: id, user: req.auth!.userId });
  if (!mine) throw notFound("Session not found");
  await revokeSession(id, "revoked_by_user", req, req.auth!.userId);
  res.json({ ok: true });
});

authRouter.post("/sessions/revoke-others", async (req, res) => {
  const revoked = await revokeAllSessions(req.auth!.userId, "revoked_by_user", req, {
    exceptSessionId: req.auth!.sessionId,
    actorId: req.auth!.userId,
  });
  res.json({ ok: true, revoked });
});

authRouter.get("/login-history", async (req, res) => {
  const items = await LoginEvent.find({ user: req.auth!.userId }).sort({ createdAt: -1 }).limit(50).populate("actor", "name");
  res.json({ items });
});
