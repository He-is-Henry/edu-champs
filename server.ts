import { createApp } from "./src/app";
import { env } from "./src/config/env";
import { connectDb } from "./src/db";
import { startJobs } from "./src/jobs/reminders";

async function main() {
  await connectDb(env.MONGODB_URI);
  console.log("MongoDB connected");

  startJobs();

  createApp().listen(env.PORT, () => {
    console.log(`Server is running at http://localhost:${env.PORT}`);
    const missing = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"].filter((k) => !env[k as "VAPID_PUBLIC_KEY"]?.trim());
    console.log(
      missing.length
        ? `[push] OFF: ${missing.join(" and ")} not set (loaded from ${process.cwd()}/.env). Run npm run vapid.`
        : `[push] ON (subject ${env.VAPID_SUBJECT})`,
    );
  });
}

main().catch((err) => {
  console.error("Failed to start server", err);
  process.exit(1);
});
