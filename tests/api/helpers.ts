import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, inject } from "vitest";
import { createApp } from "../../src/app";
import { connectDb } from "../../src/db";
import { Cohort } from "../../src/models/Cohort";
import { Enrollment } from "../../src/models/Enrollment";
import { User } from "../../src/models/User";
import { generateInviteCode } from "../../src/utils/tokens";

export const app = createApp();
export const PASSWORD = "Sup3rSecret!";

/** Call once at the top of a test file: connects to a private DB and wipes it between tests. */
export function useTestDb() {
  const dbName = `educhamps_test_${crypto.randomBytes(5).toString("hex")}`;
  beforeAll(async () => {
    await connectDb(inject("mongoUri"), dbName);
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  });
  beforeEach(async () => {
    const collections = await mongoose.connection.db!.collections();
    await Promise.all(collections.map((c) => c.deleteMany({})));
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
}

export async function makeCohort(name = "Test Cohort", extra: Record<string, unknown> = {}) {
  return Cohort.create({
    name,
    slug: name.toLowerCase().replace(/\W+/g, "-") + "-" + crypto.randomBytes(2).toString("hex"),
    invite: { code: generateInviteCode(), enabled: true },
    ...extra,
  });
}

export async function makeUser(
  over: Partial<{ name: string; email: string; role: "admin" | "student"; status: "active" | "suspended"; country: string }> = {},
) {
  return User.create({
    name: "Test User",
    email: `user${crypto.randomBytes(3).toString("hex")}@example.com`,
    country: "Nigeria",
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    ...over,
  });
}

export async function enroll(userId: unknown, cohortId: unknown, extra: Record<string, unknown> = {})  {
  return Enrollment.create({ user: userId as string, cohort: cohortId as string, ...extra });
}

export const UA_DESKTOP =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
export const UA_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

export async function loginAs(
  email: string,
  opts: { ip?: string; ua?: string; password?: string } = {},
) {
  const req = request(app).post("/api/auth/login");
  if (opts.ip) req.set("X-Forwarded-For", opts.ip);
  if (opts.ua) req.set("User-Agent", opts.ua);
  const res = await req.send({ email, password: opts.password ?? PASSWORD });
  const cookies = (res.headers["set-cookie"] as unknown as string[] | undefined) ?? [];
  return {
    res,
    token: res.body.accessToken as string,
    cookie: cookies.map((c) => c.split(";")[0]).join("; "),
    auth: { Authorization: `Bearer ${res.body.accessToken}` },
  };
}

/** Create an admin and log them in. */
export async function adminLogin() {
  // Reuse the admin if a test sets up twice
  const admin = (await User.findOne({ email: "admin@example.com" })) ?? (await makeUser({ name: "Admin", email: "admin@example.com", role: "admin" }));
  return { admin, ...(await loginAs(admin.email)) };
}

/** Create a student and log them in. */
export async function studentLogin(over: Parameters<typeof makeUser>[0] = {}) {
  const user = await makeUser(over);
  return { user, ...(await loginAs(user.email)) };
}
