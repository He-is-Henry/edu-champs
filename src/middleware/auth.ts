import type { NextFunction, Request, Response } from "express";
import { AuthSession } from "../models/AuthSession";
import { User } from "../models/User";
import { forbidden, notFound, unauthorized } from "../utils/httpError";
import { oid } from "../utils/misc";
import { verifyAccessToken } from "../utils/tokens";

export interface AuthContext {
  userId: string;
  role: "admin" | "student";
  sessionId: string;
  /** Set when an admin is previewing the student pages as someone else (read-only). */
  viewAs?: { actorId: string; name: string };
}

// "View as student" only works for plain reads on the pages students use
const VIEW_AS_ALLOWED = ["/api/cohorts", "/api/profiles"];

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

/** Verifies the bearer token AND that its session has not been revoked. */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw unauthorized();

  let payload;
  try {
    payload = verifyAccessToken(header.slice(7));
  } catch {
    throw unauthorized("Access token is invalid or expired", "TOKEN_EXPIRED");
  }

  const session = await AuthSession.findOne({
    _id: payload.sid,
    user: payload.sub,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  }).select("_id");
  if (!session) throw unauthorized("This session has ended. Please log in again.", "SESSION_REVOKED");

  const user = await User.findById(payload.sub).select("role status");
  if (!user || user.status !== "active") {
    throw unauthorized("Account is not active", "SESSION_REVOKED");
  }

  req.auth = { userId: user.id, role: user.role as "admin" | "student", sessionId: session.id };

  // Admin preview: act as a student, read-only. Anyone else sending the header is ignored.
  const viewAsId = req.get("x-view-as");
  if (viewAsId && user.role === "admin") {
    if (req.method !== "GET" || !VIEW_AS_ALLOWED.includes(req.baseUrl)) {
      throw forbidden("Student preview is read-only", "VIEW_AS_READ_ONLY");
    }
    const target = await User.findById(oid(viewAsId, "User")).select("name");
    if (!target) throw notFound("User not found");
    req.auth = {
      userId: target.id,
      role: "student", // always the student experience, even when previewing another admin
      sessionId: session.id,
      viewAs: { actorId: user.id, name: target.name },
    };
  }
  next();
}

export const requireAdmin = (req: Request, _res: Response, next: NextFunction) => {
  if (req.auth?.role !== "admin") throw forbidden("Admin access required");
  next();
};
