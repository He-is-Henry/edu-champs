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
  });
}

main().catch((err) => {
  console.error("Failed to start server", err);
  process.exit(1);
});
