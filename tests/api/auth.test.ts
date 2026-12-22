import request from "supertest";
import { describe, expect, it } from "vitest";
import { AuthSession } from "../../src/models/AuthSession";
import { Enrollment } from "../../src/models/Enrollment";
import { LoginEvent } from "../../src/models/LoginEvent";
import { User } from "../../src/models/User";
import { PASSWORD, app, loginAs, makeCohort, makeUser, studentLogin, useTestDb } from "./helpers";

useTestDb();

const signupBody = (inviteCode: string, over = {}) => ({
  inviteCode,
  name: "Ada Lovelace",
  email: "Ada@Example.com",
  password: PASSWORD,
  country: "Nigeria",
  ...over,
});

describe("POST /api/auth/signup", () => {
  it("creates the user, enrols them in the cohort and logs them in", async () => {
    const cohort = await makeCohort();
    const res = await request(app).post("/api/auth/signup").send(signupBody(cohort.invite!.code!));

    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.user.email).toBe("ada@example.com");
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.headers["set-cookie"]?.[0]).toMatch(/ec_refresh=.*HttpOnly/i);

    const user = await User.findOne({ email: "ada@example.com" });
    expect(user?.role).toBe("student");
    expect(await Enrollment.countDocuments({ user: user!._id, cohort: cohort._id })).toBe(1);
    expect(await LoginEvent.countDocuments({ user: user!._id, type: "signup" })).toBe(1);
  });

  it("accepts the invite code in any case", async () => {
    const cohort = await makeCohort();
    const res = await request(app)
      .post("/api/auth/signup")
      .send(signupBody(cohort.invite!.code!.toLowerCase()));
    expect(res.status).toBe(201);
  });

  it("rejects an unknown invite code", async () => {
    const res = await request(app).post("/api/auth/signup").send(signupBody("NOPE123456"));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_INVITE");
  });

  it("rejects a disabled invite", async () => {
    const cohort = await makeCohort("Closed", { invite: { code: "CLOSEDCODE", enabled: false } });
    const res = await request(app).post("/api/auth/signup").send(signupBody(cohort.invite!.code!));
    expect(res.body.error.code).toBe("INVALID_INVITE");
  });

  it("rejects an expired invite", async () => {
    const cohort = await makeCohort("Old", {
      invite: { code: "EXPIREDCODE", enabled: true, expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await request(app).post("/api/auth/signup").send(signupBody(cohort.invite!.code!));
    expect(res.body.error.code).toBe("INVALID_INVITE");
  });

  it("rejects a completed cohort", async () => {
    const cohort = await makeCohort("Done", { status: "completed" });
    const res = await request(app).post("/api/auth/signup").send(signupBody(cohort.invite!.code!));
    expect(res.body.error.code).toBe("INVALID_INVITE");
  });

  it("rejects a duplicate email", async () => {
    const cohort = await makeCohort();
    await makeUser({ email: "ada@example.com" });
    const res = await request(app).post("/api/auth/signup").send(signupBody(cohort.invite!.code!));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("validates the body", async () => {
    const cohort = await makeCohort();
    const res = await request(app)
      .post("/api/auth/signup")
      .send(signupBody(cohort.invite!.code!, { password: "short", email: "not-an-email", country: "" }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.issues.map((i: { path: string }) => i.path)).toEqual(
      expect.arrayContaining(["password", "email", "country"]),
    );
  });

  it("cannot be used to become an admin", async () => {
    const cohort = await makeCohort();
    const res = await request(app)
      .post("/api/auth/signup")
      .send(signupBody(cohort.invite!.code!, { role: "admin" }));
    expect(res.body.user.role).toBe("student");
  });
});

describe("POST /api/auth/login", () => {
  it("logs in and sets the refresh cookie", async () => {
    const user = await makeUser();
    const { res } = await loginAs(user.email);
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.headers["set-cookie"]?.[0]).toContain("Path=/api/auth");
    expect((await User.findById(user._id))?.lastLoginAt).toBeTruthy();
  });

  it("gives the same error for a wrong password and an unknown email", async () => {
    const user = await makeUser();
    const wrong = await loginAs(user.email, { password: "WrongPassword1" });
    const unknown = await loginAs("nobody@example.com");
    expect(wrong.res.status).toBe(401);
    expect(unknown.res.status).toBe(401);
    expect(wrong.res.body.error.message).toBe(unknown.res.body.error.message);
  });

  it("blocks suspended accounts", async () => {
    const user = await makeUser({ status: "suspended" });
    const { res } = await loginAs(user.email);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("ACCOUNT_SUSPENDED");
  });

  it("never returns the password hash", async () => {
    const user = await makeUser();
    const { res } = await loginAs(user.email);
    expect(JSON.stringify(res.body)).not.toContain("passwordHash");
  });
});

describe("GET /api/auth/me", () => {
  it("requires a token", async () => {
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
  });

  it("rejects a garbage token", async () => {
    const res = await request(app).get("/api/auth/me").set("Authorization", "Bearer abc.def.ghi");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_EXPIRED");
  });

  it("returns the user with their cohort history", async () => {
    const cohort = await makeCohort("Edu-Champs 2.0");
    const { user, auth } = await studentLogin();
    await Enrollment.create({ user: user._id, cohort: cohort._id });
    const res = await request(app).get("/api/auth/me").set(auth);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(user.email);
    expect(res.body.enrollments[0].cohort.name).toBe("Edu-Champs 2.0");
  });
});

describe("refresh tokens", () => {
  it("rotates the refresh token and issues a new access token", async () => {
    const user = await makeUser();
    const first = await loginAs(user.email);
    const res = await request(app).post("/api/auth/refresh").set("Cookie", first.cookie);
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
    const newCookie = res.headers["set-cookie"]?.[0].split(";")[0];
    expect(newCookie).toBeTruthy();
    expect(newCookie).not.toBe(first.cookie);
  });

  it("tolerates the old token for a moment (two tabs refreshing together)", async () => {
    const user = await makeUser();
    const first = await loginAs(user.email);
    await request(app).post("/api/auth/refresh").set("Cookie", first.cookie);
    const again = await request(app).post("/api/auth/refresh").set("Cookie", first.cookie);
    expect(again.status).toBe(200);
    expect(again.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects the old token once the grace window has passed", async () => {
    const user = await makeUser();
    const first = await loginAs(user.email);
    await request(app).post("/api/auth/refresh").set("Cookie", first.cookie);
    await AuthSession.updateMany({}, { rotatedAt: new Date(Date.now() - 60_000) });
    const res = await request(app).post("/api/auth/refresh").set("Cookie", first.cookie);
    expect(res.status).toBe(401);
  });

  it("rejects a missing cookie", async () => {
    expect((await request(app).post("/api/auth/refresh")).status).toBe(401);
  });

  it("stops working for suspended users", async () => {
    const user = await makeUser();
    const login = await loginAs(user.email);
    await User.updateOne({ _id: user._id }, { status: "suspended" });
    const res = await request(app).post("/api/auth/refresh").set("Cookie", login.cookie);
    expect(res.status).toBe(401);
  });
});

describe("POST /api/auth/logout", () => {
  it("revokes the session so the access token stops working immediately", async () => {
    const user = await makeUser();
    const login = await loginAs(user.email);
    expect((await request(app).get("/api/auth/me").set(login.auth)).status).toBe(200);

    const out = await request(app).post("/api/auth/logout").set("Cookie", login.cookie);
    expect(out.status).toBe(200);

    const after = await request(app).get("/api/auth/me").set(login.auth);
    expect(after.status).toBe(401);
    expect(after.body.error.code).toBe("SESSION_REVOKED");

    const refresh = await request(app).post("/api/auth/refresh").set("Cookie", login.cookie);
    expect(refresh.status).toBe(401);
    expect(await LoginEvent.countDocuments({ user: user._id, type: "logout" })).toBe(1);
  });
});

describe("POST /api/auth/change-password", () => {
  it("changes the password, keeps this session, revokes the others", async () => {
    const user = await makeUser();
    const here = await loginAs(user.email);
    const elsewhere = await loginAs(user.email);

    const res = await request(app)
      .post("/api/auth/change-password")
      .set(here.auth)
      .send({ currentPassword: PASSWORD, newPassword: "BrandNewPass9" });
    expect(res.status).toBe(200);
    expect(res.body.otherSessionsRevoked).toBe(1);

    expect((await request(app).get("/api/auth/me").set(here.auth)).status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(elsewhere.auth)).status).toBe(401);
    expect((await loginAs(user.email)).res.status).toBe(401);
    expect((await loginAs(user.email, { password: "BrandNewPass9" })).res.status).toBe(200);
  });

  it("requires the correct current password", async () => {
    const { auth } = await studentLogin();
    const res = await request(app)
      .post("/api/auth/change-password")
      .set(auth)
      .send({ currentPassword: "wrong", newPassword: "BrandNewPass9" });
    expect(res.status).toBe(400);
  });
});
