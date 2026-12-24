import request from "supertest";
import { describe, expect, it } from "vitest";
import { AuthSession } from "../../src/models/AuthSession";
import { LoginEvent } from "../../src/models/LoginEvent";
import { UA_DESKTOP, UA_IPHONE, adminLogin, app, loginAs, makeUser, studentLogin, useTestDb } from "./helpers";

useTestDb();

describe("login tracking", () => {
  it("records IP, location and device on the session and on the login event", async () => {
    const user = await makeUser();
    await loginAs(user.email, { ip: "8.8.8.8", ua: UA_IPHONE });

    const session = await AuthSession.findOne({ user: user._id });
    expect(session?.ip).toBe("8.8.8.8");
    expect(session?.location?.country).toBe("US");
    expect(session?.device?.type).toBe("mobile");
    expect(session?.device?.os).toContain("iOS");

    const event = await LoginEvent.findOne({ user: user._id, type: "login" });
    expect(event?.ip).toBe("8.8.8.8");
    expect(event?.device?.type).toBe("mobile");
  });

  it("records failed attempts, including for unknown emails", async () => {
    const user = await makeUser();
    await loginAs(user.email, { ip: "8.8.4.4", ua: UA_DESKTOP, password: "WrongPassword1" });
    await loginAs("ghost@example.com", { ip: "8.8.4.4" });

    const bad = await LoginEvent.findOne({ type: "login_failed", user: user._id });
    expect(bad?.reason).toBe("bad_password");
    expect(bad?.ip).toBe("8.8.4.4");

    const ghost = await LoginEvent.findOne({ type: "login_failed", email: "ghost@example.com" });
    expect(ghost?.reason).toBe("unknown_email");
    expect(ghost?.user).toBeUndefined();
  });

  it("flags private addresses as a local network rather than inventing a location", async () => {
    const user = await makeUser();
    await loginAs(user.email, { ip: "192.168.1.20" });
    const session = await AuthSession.findOne({ user: user._id });
    expect(session?.location?.label).toBe("Private network");
  });

  it("updates the session's last-seen location when the refresh token is used elsewhere", async () => {
    const user = await makeUser();
    const login = await loginAs(user.email, { ip: "8.8.8.8", ua: UA_DESKTOP });
    await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", login.cookie)
      .set("X-Forwarded-For", "1.1.1.1")
      .set("User-Agent", UA_IPHONE);
    const session = await AuthSession.findOne({ user: user._id });
    expect(session?.ip).toBe("1.1.1.1");
    expect(session?.device?.type).toBe("mobile");
  });
});

describe("my devices", () => {
  it("lists live sessions and flags the current one", async () => {
    const user = await makeUser();
    const laptop = await loginAs(user.email, { ip: "8.8.8.8", ua: UA_DESKTOP });
    await loginAs(user.email, { ip: "8.8.4.4", ua: UA_IPHONE });

    const res = await request(app).get("/api/auth/sessions").set(laptop.auth);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(res.body.items[0].refreshHash).toBeUndefined();
  });

  it("lets a user sign out another device", async () => {
    const user = await makeUser();
    const laptop = await loginAs(user.email);
    const phone = await loginAs(user.email, { ua: UA_IPHONE });

    const list = await request(app).get("/api/auth/sessions").set(laptop.auth);
    const phoneSession = list.body.items.find((s: { current: boolean }) => !s.current);

    const del = await request(app).delete(`/api/auth/sessions/${phoneSession.id}`).set(laptop.auth);
    expect(del.status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(phone.auth)).status).toBe(401);
    expect((await request(app).get("/api/auth/me").set(laptop.auth)).status).toBe(200);
  });

  it("does not let a user revoke someone else's session", async () => {
    const a = await studentLogin();
    const b = await studentLogin();
    const bSession = await AuthSession.findOne({ user: b.user._id });
    const res = await request(app).delete(`/api/auth/sessions/${bSession!.id}`).set(a.auth);
    expect(res.status).toBe(404);
    expect((await request(app).get("/api/auth/me").set(b.auth)).status).toBe(200);
  });

  it("signs out all other devices", async () => {
    const user = await makeUser();
    const keep = await loginAs(user.email);
    const other = await loginAs(user.email);
    const res = await request(app).post("/api/auth/sessions/revoke-others").set(keep.auth);
    expect(res.body.revoked).toBe(1);
    expect((await request(app).get("/api/auth/me").set(other.auth)).status).toBe(401);
    expect((await request(app).get("/api/auth/me").set(keep.auth)).status).toBe(200);
  });

  it("shows the user their own login history, failures included", async () => {
    const user = await makeUser();
    await loginAs(user.email, { password: "WrongPassword1" });
    const ok = await loginAs(user.email);
    const res = await request(app).get("/api/auth/login-history").set(ok.auth);
    const types = res.body.items.map((e: { type: string }) => e.type);
    expect(types).toEqual(expect.arrayContaining(["login", "login_failed"]));
  });
});

describe("admin view of a user's logins", () => {
  it("shows devices, locations and the full event trail", async () => {
    const admin = await adminLogin();
    const student = await makeUser({ name: "Tunde" });
    await loginAs(student.email, { ip: "8.8.8.8", ua: UA_IPHONE });
    await loginAs(student.email, { ip: "8.8.8.8", password: "WrongPassword1" });

    const res = await request(app).get(`/api/admin/users/${student.id}`).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.sessions).toHaveLength(1);
    expect(res.body.sessions[0]).toMatchObject({ active: true, ip: "8.8.8.8" });
    expect(res.body.sessions[0].refreshHash).toBeUndefined();
    expect(res.body.events.map((e: { type: string }) => e.type)).toEqual(
      expect.arrayContaining(["login", "login_failed"]),
    );
  });

  it("can revoke a single session or every session, and the audit log records who did it", async () => {
    const admin = await adminLogin();
    const student = await makeUser();
    const s1 = await loginAs(student.email);
    const s2 = await loginAs(student.email);

    const detail = await request(app).get(`/api/admin/users/${student.id}`).set(admin.auth);
    const sid = detail.body.sessions[0].id;
    expect((await request(app).delete(`/api/admin/users/${student.id}/sessions/${sid}`).set(admin.auth)).status).toBe(200);

    const all = await request(app).post(`/api/admin/users/${student.id}/revoke-sessions`).set(admin.auth);
    expect(all.body.revoked).toBe(1);
    expect((await request(app).get("/api/auth/me").set(s1.auth)).status).toBe(401);
    expect((await request(app).get("/api/auth/me").set(s2.auth)).status).toBe(401);

    const event = await LoginEvent.findOne({ user: student._id, type: "session_revoked" });
    expect(String(event?.actor)).toBe(admin.admin.id);
  });
});
