import { Router, type Request } from "express";
import { authenticate } from "../../middleware/auth";
import { Attendance } from "../../models/Attendance";
import { ClassSession } from "../../models/ClassSession";
import { Cohort } from "../../models/Cohort";
import { Enrollment, INACTIVE_ENROLLMENT } from "../../models/Enrollment";
import { Team } from "../../models/Team";
import { forbidden, notFound } from "../../utils/httpError";
import { joinWindow } from "../../utils/joinWindow";
import { oid } from "../../utils/misc";

export const cohortsRouter = Router();
cohortsRouter.use(authenticate);

/** Present only when an admin is previewing the student pages as someone else. */
const viewingAs = (req: Request) =>
  req.auth!.viewAs ? { id: req.auth!.userId, name: req.auth!.viewAs.name } : null;

/** Cohorts I belong to, newest first. Powers the dashboard and the profile history. */
cohortsRouter.get("/mine", async (req, res) => {
  const enrollments = await Enrollment.find({ user: req.auth!.userId, status: { $nin: INACTIVE_ENROLLMENT } })
    .sort({ createdAt: -1 })
    .populate("cohort", "name slug description status startDate endDate sprints")
    .populate("team", "name project");
  res.json({ items: enrollments, viewingAs: viewingAs(req) });
});

cohortsRouter.get("/:id", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const isAdmin = req.auth!.role === "admin";

  const enrollment = await Enrollment.findOne({
    user: req.auth!.userId,
    cohort: id,
    status: { $nin: INACTIVE_ENROLLMENT },
  }).populate(
    "team",
    "name project",
  );
  if (!enrollment && !isAdmin) throw forbidden("You are not enrolled in this cohort");

  const cohort = await Cohort.findById(id).select("-invite");
  if (!cohort) throw notFound("Cohort not found");

  const sessions = await ClassSession.find({ cohort: id }).sort({ startsAt: 1 });
  const marks = await Attendance.find({
    user: req.auth!.userId,
    session: { $in: sessions.map((s) => s._id) },
  });
  const markBySession = new Map(marks.map((m) => [String(m.session), m.status]));

  let teammates: unknown[] = [];
  const teamId = enrollment?.team && "_id" in enrollment.team ? enrollment.team._id : null;
  if (teamId) {
    const mates = await Enrollment.find({ cohort: id, team: teamId }).populate("user", "name country");
    teammates = mates.map((m) => m.user);
  }

  // Students never receive the meeting link here. They get it from the /join endpoint, and only
  // during the join window, which is also what records their attendance.
  const now = new Date();
  const items = sessions.map((s) => {
    const { opensAt, closesAt, isOpen } = joinWindow(s.startsAt, now);
    const json = s.toJSON();
    if (!isAdmin) delete json.meetUrl;
    return {
      ...json,
      hasMeetLink: !!s.meetUrl,
      joinOpensAt: opensAt,
      joinClosesAt: closesAt,
      joinOpen: isOpen,
      myAttendance: markBySession.get(String(s._id)) ?? null,
    };
  });
  const pastSessions = sessions.filter((s) => s.endsAt < new Date()).length;
  const attended = marks.filter((m) => m.status === "present" || m.status === "late").length;

  res.json({
    cohort,
    enrollment,
    team: enrollment?.team ?? null,
    teammates,
    sessions: items,
    attendance: { attended, heldSoFar: pastSessions, total: sessions.length },
    teams: isAdmin ? await Team.find({ cohort: id }) : undefined,
    viewingAs: viewingAs(req),
  });
});

/**
 * "Join" button. Returns the meeting link only inside the join window and, for students, marks
 * them present (unless an admin already set their attendance by hand).
 */
cohortsRouter.post("/:id/sessions/:sid/join", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const isAdmin = req.auth!.role === "admin";
  if (!isAdmin) {
    const member = await Enrollment.exists({ user: req.auth!.userId, cohort: id, status: { $nin: INACTIVE_ENROLLMENT } });
    if (!member) throw forbidden("You are not enrolled in this cohort");
  }
  const session = await ClassSession.findOne({ _id: oid(req.params.sid, "Session"), cohort: id });
  if (!session) throw notFound("Session not found");
  if (!session.meetUrl) throw notFound("No meeting link has been added for this session yet", "NO_MEET_LINK");

  if (!isAdmin) {
    const { opensAt, closesAt, isOpen } = joinWindow(session.startsAt);
    if (!isOpen) {
      throw forbidden(
        new Date() < opensAt ? "This session isn't open to join yet." : "The join window for this session has closed.",
        "JOIN_CLOSED",
      );
    }
    // Create the mark only if nobody set one by hand, and keep the first join time
    try {
      await Attendance.updateOne(
        { session: session._id, user: req.auth!.userId },
        { $setOnInsert: { status: "present", source: "auto", joinedAt: new Date() } },
        { upsert: true },
      );
    } catch (err) {
      // A double click can race two upserts; the mark exists either way
      if ((err as { code?: number }).code !== 11000) throw err;
    }
  }
  res.json({ url: session.meetUrl });
});

/** Everyone in a cohort, for the "people" list. Names, countries and teams only; no emails. */
cohortsRouter.get("/:id/members", async (req, res) => {
  const id = oid(req.params.id, "Cohort");
  const isAdmin = req.auth!.role === "admin";

  if (!isAdmin) {
    const mine = await Enrollment.exists({ user: req.auth!.userId, cohort: id, status: { $nin: INACTIVE_ENROLLMENT } });
    if (!mine) throw forbidden("You are not enrolled in this cohort");
  }
  if (!(await Cohort.exists({ _id: id }))) throw notFound("Cohort not found");

  const members = await Enrollment.find({ cohort: id, status: { $nin: INACTIVE_ENROLLMENT } })
    .populate({ path: "user", select: "name country status" })
    .populate("team", "name");

  const items = members
    .filter((m) => m.user && (m.user as unknown as { status: string }).status === "active")
    .map((m) => {
      const u = m.user as unknown as { id: string; name: string; country?: string };
      return {
        id: u.id,
        name: u.name,
        country: u.country ?? null,
        team: m.team ? { id: (m.team as unknown as { id: string }).id, name: (m.team as unknown as { name: string }).name } : null,
        status: m.status,
        joinedAt: m.createdAt,
        isMe: u.id === req.auth!.userId,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  res.json({ items });
});
