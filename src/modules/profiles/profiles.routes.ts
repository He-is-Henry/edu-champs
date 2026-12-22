import { Router } from "express";
import { authenticate } from "../../middleware/auth";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { User } from "../../models/User";
import { forbidden, notFound } from "../../utils/httpError";
import { oid } from "../../utils/misc";

export const profilesRouter = Router();
profilesRouter.use(authenticate);

/**
 * A student's public profile: who they are and which cohorts they've been part of.
 * Visible to yourself, admins, and anyone who shares a cohort with them.
 * Never includes email, status, or any login information.
 */
profilesRouter.get("/:userId", async (req, res) => {
  const targetId = oid(req.params.userId, "Profile");
  const viewerId = req.auth!.userId;

  if (targetId !== viewerId && req.auth!.role !== "admin") {
    const mine = await Enrollment.distinct("cohort", { user: viewerId, status: { $nin: INACTIVE_ENROLLMENT } });
    const shared = await Enrollment.exists({ user: targetId, cohort: { $in: mine }, status: { $nin: INACTIVE_ENROLLMENT } });
    if (!shared) throw forbidden("You can only view people in your cohorts");
  }

  const user = await User.findById(targetId).select("name country createdAt status");
  if (!user || user.status !== "active") throw notFound("Profile not found");

  const enrollments = await Enrollment.find({ user: targetId, status: { $nin: INACTIVE_ENROLLMENT } })
    .sort({ createdAt: -1 })
    .populate("cohort", "name slug status")
    .populate("team", "name project");

  res.json({
    id: user.id,
    name: user.name,
    country: user.country ?? null,
    memberSince: user.createdAt,
    cohorts: enrollments.map((e) => ({
      id: (e.cohort as unknown as { id: string }).id,
      name: (e.cohort as unknown as { name: string }).name,
      status: e.status, // active | completed
      joinedAt: e.createdAt,
      team: e.team ? (e.team as unknown as { name: string }).name : null,
    })),
  });
});
