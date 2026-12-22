import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(3500),
  MONGODB_URI: z.string().default("mongodb://127.0.0.1:27017/edu-champs"),
  JWT_ACCESS_SECRET: z.string().min(16).default("dev-only-access-secret-change-me"),
  ACCESS_TOKEN_SECONDS: z.coerce.number().default(900),
  REFRESH_TOKEN_DAYS: z.coerce.number().default(30),
  CLIENT_ORIGIN: z.string().default("http://localhost:3000"),
  TRUST_PROXY: z.coerce.number().default(0),
  COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
  SEED_ADMIN_EMAIL: z.string().default("admin@educhamps.local"),
  SEED_ADMIN_PASSWORD: z.string().default("ChangeMe123!"),
});

export const env = schema.parse(process.env);

if (env.NODE_ENV === "production" && env.JWT_ACCESS_SECRET.startsWith("dev-only")) {
  throw new Error("JWT_ACCESS_SECRET must be set to a strong value in production");
}
