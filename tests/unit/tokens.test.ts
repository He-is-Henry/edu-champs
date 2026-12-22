import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import {
  generateInviteCode,
  generateRefreshToken,
  generateTempPassword,
  hashToken,
  signAccessToken,
  verifyAccessToken,
} from "../../src/utils/tokens";

describe("access tokens", () => {
  it("round-trips the payload", () => {
    const token = signAccessToken({ sub: "u1", role: "admin", sid: "s1" });
    expect(verifyAccessToken(token)).toMatchObject({ sub: "u1", role: "admin", sid: "s1" });
  });

  it("rejects a token signed with another secret", () => {
    const forged = jwt.sign({ sub: "u1", role: "admin", sid: "s1" }, "some-other-secret-value-1234");
    expect(() => verifyAccessToken(forged)).toThrow();
  });

  it("rejects an expired token", () => {
    const expired = jwt.sign({ sub: "u1", role: "student", sid: "s1" }, env.JWT_ACCESS_SECRET, {
      expiresIn: -10,
    });
    expect(() => verifyAccessToken(expired)).toThrow();
  });
});

describe("refresh tokens", () => {
  it("stores only a hash that matches the raw token", () => {
    const { token, hash } = generateRefreshToken();
    expect(hash).toBe(hashToken(token));
    expect(hash).not.toContain(token);
  });

  it("generates unique tokens", () => {
    expect(generateRefreshToken().token).not.toBe(generateRefreshToken().token);
  });
});

describe("codes and passwords", () => {
  it("invite codes are 10 readable characters", () => {
    expect(generateInviteCode()).toMatch(/^[A-HJ-NP-Z2-9]{10}$/);
  });
  it("temp passwords look like XXXX-XXXX-XXXX", () => {
    expect(generateTempPassword()).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){2}$/);
  });
});
