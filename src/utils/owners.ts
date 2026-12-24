import { Enrollment, INACTIVE_ENROLLMENT } from "../models/Enrollment";

export type TaskMode = "team" | "individual";

/**
 * Who a submission belongs to. Team tasks belong to the team (or to the person if they have none yet);
 * individual tasks always belong to the person.
 */
export const ownerKeyFor = (e: { team?: unknown; user: unknown }, mode: TaskMode) =>
  mode === "team" && e.team ? `team:${e.team}` : `user:${e.user}`;

/** Active members of a cohort, each with the key their submission for this kind of task would use. */
export async function membersWithOwnerKey(cohortId: unknown, mode: TaskMode) {
  const rows = await Enrollment.find({ cohort: cohortId as string, status: { $nin: INACTIVE_ENROLLMENT } }, "user team");
  return rows.map((e) => ({ userId: String(e.user), team: e.team ? String(e.team) : null, ownerKey: ownerKeyFor(e, mode) }));
}
