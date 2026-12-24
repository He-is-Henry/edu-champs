/**
 * One-off: move to "tasks".
 *
 * Before this change a cohort had at most one project per team. Now a cohort has any number of tasks
 * (projects, final projects, assignments). This script:
 *  1. gives every cohort that has old submissions a published "Final project" task (deadline taken from the old cohort setting),
 *  2. attaches those submissions to it,
 *  3. rebuilds the Submission indexes so the old "one per cohort" rule is replaced by "one per task".
 *
 * Safe to run more than once. Run it BEFORE restarting the server with the new code:  npm run migrate:tasks
 */
import "dotenv/config";
import { env } from "../src/config/env";
import { connectDb, disconnectDb } from "../src/db";
import { Cohort } from "../src/models/Cohort";
import { Submission } from "../src/models/Submission";
import { Task } from "../src/models/Task";

import { promises } from "node:dns";

promises.setServers(["1.1.1.1", "8.8.8.8"]);

async function main() {
  await connectDb(env.MONGODB_URI);
  // Raw collection: the typed model would hide documents that have no `task` yet
  const raw = Submission.collection;
  const cohortIds = await raw.distinct("cohort", { task: { $exists: false } });
  for (const id of cohortIds) {
    const cohort = await Cohort.findById(id);
    const task = await Task.create({
      cohort: id,
      kind: "project",
      title: "Final project",
      isFinal: true,
      mode: "team",
      published: true,
      dueAt: cohort?.submissionsCloseAt ?? undefined,
    });
    const res = await raw.updateMany(
      { cohort: id, task: { $exists: false } },
      { $set: { task: task._id } },
    );
    console.log(
      `Cohort ${cohort?.name ?? id}: created "Final project", moved ${res.modifiedCount} submissions`,
    );
  }
  if (!cohortIds.length) console.log("No old submissions to move.");
  await Submission.syncIndexes();
  console.log("Submission indexes rebuilt.");
  await disconnectDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
