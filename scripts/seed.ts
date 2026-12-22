import bcrypt from "bcryptjs";
import { pathToFileURL } from "node:url";
import { env } from "../src/config/env";
import { connectDb, disconnectDb } from "../src/db";
import { ClassSession } from "../src/models/ClassSession";
import { Cohort } from "../src/models/Cohort";
import { Team } from "../src/models/Team";
import { User } from "../src/models/User";
import { generateInviteCode } from "../src/utils/tokens";

// Times in the timetable are WAT (UTC+1)
const wat = (day: number, hour: number) =>
  new Date(Date.UTC(2026, 11, day, hour - 1, 0, 0));

export async function seed() {
  const adminEmail = env.SEED_ADMIN_EMAIL.toLowerCase();
  let admin = await User.findOne({ email: adminEmail });
  if (!admin) {
    admin = await User.create({
      name: "Edu-Champs Admin",
      email: adminEmail,
      role: "admin",
      country: "Nigeria",
      passwordHash: await bcrypt.hash(env.SEED_ADMIN_PASSWORD, 10),
    });
    console.log(`Created admin ${adminEmail}`);
  }

  const slug = "edu-champs-5-c2ny";
  let cohort = await Cohort.findOne({ slug });
  if (cohort) {
    console.log("Cohort already seeded, leaving it alone");
    return { admin, cohort };
  }

  cohort = await Cohort.create({
    name: "Edu-Champs 5.0: Christmas-to-New-Year Hackathon",
    slug,
    description:
      "Two sprints of project-based frontend learning. Learn, build, collaborate.",
    status: "active",
    startDate: wat(21, 8),
    endDate: wat(31, 21),
    sprints: [
      {
        name: "Sprint 1: Christmas Build",
        startsAt: wat(21, 8),
        endsAt: wat(24, 21),
      },
      {
        name: "Sprint 2: New Year Countdown",
        startsAt: wat(28, 8),
        endsAt: wat(31, 21),
      },
    ],
    invite: { code: generateInviteCode(), enabled: true },
  });

  await Team.create([
    {
      cohort: cohort._id,
      name: "Team Wish Cards",
      project: "Digital Christmas Wish Cards",
    },
    {
      cohort: cohort._id,
      name: "Team Spinboard",
      project: "Christmas Gift Spinboard",
    },
    { cohort: cohort._id, name: "Team Chat Santa", project: "Chat Santa" },
  ]);

  const sprint = "Sprint 1: Christmas Build";
  await ClassSession.create([
    {
      cohort: cohort._id,
      sprint,
      kind: "live",
      title: "Day 1: Welcome, HTML & CSS Essentials, Project Planning",
      startsAt: wat(21, 20),
      endsAt: wat(21, 21),
    },
    {
      cohort: cohort._id,
      sprint,
      kind: "live",
      title: "Day 2: JavaScript Fundamentals and DOM Manipulation",
      startsAt: wat(22, 19),
      endsAt: wat(22, 20),
    },
    {
      cohort: cohort._id,
      sprint,
      kind: "team",
      title: "Day 2: Project-specific Implementation",
      startsAt: wat(22, 20),
      endsAt: wat(22, 21),
    },
    {
      cohort: cohort._id,
      sprint,
      kind: "live",
      title: "Day 3: Advanced JavaScript and CSS Enhancements",
      startsAt: wat(23, 19),
      endsAt: wat(23, 20),
    },
    {
      cohort: cohort._id,
      sprint,
      kind: "team",
      title: "Day 3: Project Refinement",
      startsAt: wat(23, 20),
      endsAt: wat(23, 21),
    },
    {
      cohort: cohort._id,
      sprint,
      kind: "live",
      title: "Day 4: Testing, Debugging and Git/GitHub",
      startsAt: wat(24, 19),
      endsAt: wat(24, 20),
    },
    {
      cohort: cohort._id,
      sprint,
      kind: "team",
      title: "Day 4: Final Project Showcase",
      startsAt: wat(24, 20),
      endsAt: wat(24, 21),
    },
  ]);

  console.log(
    `Seeded cohort "${cohort.name}". Invite code: ${cohort.invite?.code}`,
  );
  return { admin, cohort };
}

// Run only when executed directly: `npm run seed`
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  connectDb(env.MONGODB_URI)
    .then(seed)
    .then(() => disconnectDb())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
