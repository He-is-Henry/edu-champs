import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(3500),
  MONGODB_URI: z.string().default("mongodb://127.0.0.1:27017/edu-champs"),
  JWT_ACCESS_SECRET: z.string().min(16).default("dev-only-access-secret-change-me"),
  ACCESS_TOKEN_SECONDS: z.coerce.number().default(900),
  REFRESH_TOKEN_DAYS: z.coerce.number().default(30),
  // How many devices one person can be logged in on at once. The least recently used is signed out to make room.
  MAX_SESSIONS_PER_USER: z.coerce.number().int().min(1).default(5),
  // How long the login history is kept. Older entries are deleted automatically.
  LOGIN_EVENT_RETENTION_DAYS: z.coerce.number().int().min(7).default(180),
  CLIENT_ORIGIN: z.string().default("http://localhost:3000"),
  TRUST_PROXY: z.coerce.number().default(0),
  // Optional: a header that carries the real visitor address (e.g. cf-connecting-ip), used instead of counting proxies
  CLIENT_IP_HEADER: z.string().trim().toLowerCase().optional(),
  COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
  // Web push. Generate a pair with `npm run vapid`. Without them, notifications still appear in the app, just not as pushes.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default("mailto:admin@educhamps.local"),
  // Lets an outside scheduler (cron-job.org etc.) trigger session reminders on hosts that sleep. Off when unset.
  CRON_SECRET: z.string().min(16).optional(),
  SEED_ADMIN_EMAIL: z.string().default("admin@educhamps.local"),
  SEED_ADMIN_PASSWORD: z.string().default("ChangeMe123!"),
});

export const env = schema.parse(process.env);

if (env.NODE_ENV === "production" && env.JWT_ACCESS_SECRET.startsWith("dev-only")) {
  throw new Error("JWT_ACCESS_SECRET must be set to a strong value in production");
}

if (env.NODE_ENV === "production" && env.TRUST_PROXY === 0) {
  console.warn("TRUST_PROXY is 0 in production: every login will show the proxy's address (\"Local network\") instead of the real location. Open /api/ip-check from your phone to see what your host sends, then set TRUST_PROXY (or CLIENT_IP_HEADER).");
}
