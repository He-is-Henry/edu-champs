import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import type { Types } from "mongoose";
import { env } from "../../config/env";
import { AuthSession } from "../../models/AuthSession";
import { Cohort } from "../../models/Cohort";
import { LOGIN_EVENT_TYPES, LoginEvent } from "../../models/LoginEvent";
import { User } from "../../models/User";
import { getClientInfo } from "../../utils/clientInfo";
import { badRequest, conflict, forbidden, unauthorized } from "../../utils/httpError";
import { createEnrollment } from "../../utils/enroll";
import { generateRefreshToken, hashToken, signAccessToken } from "../../utils/tokens";

export const REFRESH_COOKIE = "ec_refresh";
const REFRESH_GRACE_MS = 30_000;
const DAY_MS = 86_400_000;

type EventType = (typeof LOGIN_EVENT_TYPES)[number];
type UserDoc = InstanceType<typeof User>;
type Id = string | Types.ObjectId;

// Compared against when the email is unknown, so timing doesn't reveal which emails exist
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

const cookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: env.COOKIE_SAMESITE,
  path: "/api/auth",
} as const;

export const setRefreshCookie = (res: Response, token: string) =>
  res.cookie(REFRESH_COOKIE, token, { ...cookieOptions, maxAge: env.REFRESH_TOKEN_DAYS * DAY_MS });

export const clearRefreshCookie = (res: Response) => res.clearCookie(REFRESH_COOKIE, cookieOptions);

export async function logEvent(
  req: Request,
  data: {
    type: EventType;
    user?: Id;
    email?: string;
    reason?: string;
    actor?: Id;
    session?: Id;
  },
) {
  const info = getClientInfo(req);
  await LoginEvent.create({
    ...data,
    ip: info.ip,
    userAgent: info.userAgent,
    device: info.device,
    location: info.location,
  });
}

async function openSession(user: UserDoc, req: Request) {
  const info = getClientInfo(req);
  const { token, hash } = generateRefreshToken();
  const session = await AuthSession.create({
    user: user._id,
    refreshHash: hash,
    ip: info.ip,
    userAgent: info.userAgent,
    device: info.device,
    location: info.location,
    lastUsedAt: new Date(),
    expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_DAYS * DAY_MS),
  });
  await enforceSessionLimit(user, session.id as string, req);
  return { session, refreshToken: token };
}

/** Keeps a person to MAX_SESSIONS_PER_USER devices by signing out the ones used longest ago. */
async function enforceSessionLimit(user: UserDoc, keepId: string, req: Request) {
  const live = await AuthSession.find({ user: user._id, revokedAt: null, expiresAt: { $gt: new Date() } }, "_id lastUsedAt").sort({ lastUsedAt: 1, _id: 1 });
  const excess = live.length - env.MAX_SESSIONS_PER_USER;
  if (excess <= 0) return;
  const oldest = live.filter((s) => s.id !== keepId).slice(0, excess);
  const reason = `Signed out automatically: the limit is ${env.MAX_SESSIONS_PER_USER} devices`;
  await AuthSession.updateMany({ _id: { $in: oldest.map((s) => s._id) } }, { revokedAt: new Date(), revokedReason: "session_limit" });
  for (const s of oldest) await logEvent(req, { type: "session_revoked", user: user._id, session: s._id, reason });
}

const accessTokenFor = (user: UserDoc, sessionId: string) =>
  signAccessToken({ sub: user.id, role: user.role as "admin" | "student", sid: sessionId });

const authResult = (user: UserDoc, sessionId: string) => ({
  user,
  accessToken: accessTokenFor(user, sessionId),
  expiresIn: env.ACCESS_TOKEN_SECONDS,
});

/** Finds a cohort whose invite is usable. Same error for every failure so codes can't be probed. */
export async function findJoinableCohort(code: string) {
  const cohort = await Cohort.findOne({
    "invite.code": code.trim().toUpperCase(),
    "invite.enabled": true,
  });
  const expired = cohort?.invite?.expiresAt && cohort.invite.expiresAt < new Date();
  if (!cohort || expired || cohort.status === "completed") {
    throw badRequest("This invite code is invalid or has expired", "INVALID_INVITE");
  }
  return cohort;
}

export async function signup(
  input: { inviteCode?: string; name: string; email: string; password: string; country: string; timezone?: string },
  req: Request,
) {
  // A code that is typed in but wrong is an error, not silently ignored. No code means no cohort yet.
  const cohortId = input.inviteCode ? (await findJoinableCohort(input.inviteCode))._id : null;

  if (await User.exists({ email: input.email })) {
    throw conflict("An account with this email already exists. Please log in.", "EMAIL_TAKEN");
  }

  const user = await User.create({
    name: input.name,
    email: input.email,
    country: input.country,
    timezone: input.timezone,
    passwordHash: await bcrypt.hash(input.password, 10),
  });
  if (cohortId) await createEnrollment(user._id, cohortId);

  const { session, refreshToken } = await openSession(user, req);
  await logEvent(req, { type: "signup", user: user._id, email: user.email, session: session._id });
  return { ...authResult(user, session.id), refreshToken };
}

export async function login(input: { email: string; password: string }, req: Request) {
  const user = await User.findOne({ email: input.email }).select("+passwordHash");
  const ok = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);

  if (!user || !ok) {
    await logEvent(req, {
      type: "login_failed",
      user: user?._id,
      email: input.email,
      reason: user ? "bad_password" : "unknown_email",
    });
    throw unauthorized("Incorrect email or password", "INVALID_CREDENTIALS");
  }
  if (user.status !== "active") {
    await logEvent(req, {
      type: "login_failed",
      user: user._id,
      email: user.email,
      reason: "account_suspended",
    });
    const why = user.suspendedReason ? ` Reason: ${user.suspendedReason}` : "";
    throw forbidden(`This account has been suspended.${why} Contact an Edu-Champs admin.`, "ACCOUNT_SUSPENDED");
  }

  const { session, refreshToken } = await openSession(user, req);
  user.lastLoginAt = new Date();
  await user.save();
  await logEvent(req, { type: "login", user: user._id, email: user.email, session: session._id });
  return { ...authResult(user, session.id), refreshToken };
}

/**
 * Rotates the refresh token. If the token was rotated within the last 30s (e.g. two tabs
 * refreshing together) we return a fresh access token without rotating again; the browser
 * already holds the newer cookie from the winning request.
 */
export async function refresh(rawToken: string | undefined, req: Request) {
  if (!rawToken) throw unauthorized("No refresh token", "NO_REFRESH");
  const hash = hashToken(rawToken);
  const now = new Date();
  const info = getClientInfo(req);
  const next = generateRefreshToken();

  const live = { revokedAt: null, expiresAt: { $gt: now } };
  let session = await AuthSession.findOneAndUpdate(
    { refreshHash: hash, ...live },
    {
      $set: {
        prevRefreshHash: hash,
        rotatedAt: now,
        refreshHash: next.hash,
        lastUsedAt: now,
        ip: info.ip,
        userAgent: info.userAgent,
        device: info.device,
        location: info.location,
      },
    },
    { returnDocument: "after" },
  );
  let rotated = !!session;

  if (!session) {
    session = await AuthSession.findOne({
      prevRefreshHash: hash,
      rotatedAt: { $gt: new Date(now.getTime() - REFRESH_GRACE_MS) },
      ...live,
    });
    rotated = false;
  }
  if (!session) throw unauthorized("Session expired. Please log in again.", "SESSION_REVOKED");

  const user = await User.findById(session.user);
  if (!user || user.status !== "active") {
    await AuthSession.updateOne({ _id: session._id }, { revokedAt: now, revokedReason: "account_inactive" });
    throw unauthorized("Account is not active", "SESSION_REVOKED");
  }

  return { ...authResult(user, session.id), refreshToken: rotated ? next.token : null };
}

export async function revokeSession(
  sessionId: string,
  reason: string,
  req: Request,
  actorId?: string,
) {
  const session = await AuthSession.findOneAndUpdate(
    { _id: sessionId, revokedAt: null },
    { revokedAt: new Date(), revokedReason: reason },
  );
  if (session) {
    await logEvent(req, {
      type: reason === "logout" ? "logout" : "session_revoked",
      user: session.user,
      reason,
      actor: actorId,
      session: session._id,
    });
  }
  return !!session;
}

/** Revokes every live session of a user, optionally keeping one. Returns how many were revoked. */
export async function revokeAllSessions(
  userId: string,
  reason: string,
  req: Request,
  opts: { exceptSessionId?: string; actorId?: string } = {},
) {
  const filter: Record<string, unknown> = { user: userId, revokedAt: null };
  if (opts.exceptSessionId) filter._id = { $ne: opts.exceptSessionId };
  const live = await AuthSession.find(filter).select("_id");
  if (!live.length) return 0;
  await AuthSession.updateMany(
    { _id: { $in: live.map((s) => s._id) } },
    { revokedAt: new Date(), revokedReason: reason },
  );
  await logEvent(req, {
    type: "session_revoked",
    user: userId,
    reason: `${reason} (${live.length} sessions)`,
    actor: opts.actorId,
  });
  return live.length;
}
