// Gives a student ID to every enrollment that doesn't have one yet (oldest first). Safe to re-run.
import { env } from "../src/config/env";
import { connectDb, disconnectDb } from "../src/db";
import { Enrollment } from "../src/models/Enrollment";
import { nextStudentId } from "../src/utils/enroll";

async function main() {
  await connectDb(env.MONGODB_URI);
  const missing = await Enrollment.find({
    $or: [{ studentId: null }, { studentId: { $exists: false } }],
  }).sort({ createdAt: 1 });
  for (const e of missing) {
    e.studentId = await nextStudentId(e.cohort);
    await e.save();
  }
  console.log(`Gave ${missing.length} enrollment(s) a student ID.`);
  await disconnectDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
