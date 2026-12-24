import { describe, expect, it } from "vitest";
import { describeClient, isPrivateIp, normalizeIp, pickClientIp } from "../../src/utils/clientInfo";

const CHROME_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

describe("normalizeIp", () => {
  it("strips the IPv4-mapped IPv6 prefix", () => {
    expect(normalizeIp("::ffff:8.8.8.8")).toBe("8.8.8.8");
  });
  it("maps IPv6 loopback to 127.0.0.1", () => {
    expect(normalizeIp("::1")).toBe("127.0.0.1");
  });
  it("handles missing values", () => {
    expect(normalizeIp(undefined)).toBe("unknown");
  });
});

describe("isPrivateIp", () => {
  it.each(["127.0.0.1", "10.1.2.3", "192.168.0.10", "172.16.5.5", "172.31.0.1"])("%s is private", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });
  it.each(["8.8.8.8", "172.32.0.1", "41.58.1.1"])("%s is public", (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});

describe("describeClient", () => {
  it("detects a desktop browser", () => {
    const info = describeClient("127.0.0.1", CHROME_WIN);
    expect(info.device.type).toBe("desktop");
    expect(info.device.browser).toContain("Chrome");
    expect(info.device.os).toContain("Windows");
  });

  it("detects a phone", () => {
    const info = describeClient("127.0.0.1", SAFARI_IPHONE);
    expect(info.device.type).toBe("mobile");
    expect(info.device.os).toContain("iOS");
  });

  it("labels private addresses as local instead of guessing a location", () => {
    expect(describeClient("192.168.1.5", CHROME_WIN).location.label).toBe("Private network");
    expect(describeClient("127.0.0.1", CHROME_WIN).location.label).toBe("This computer (local)");
  });

  it("resolves a public IP to a country", () => {
    expect(describeClient("8.8.8.8", CHROME_WIN).location.country).toBe("US");
  });

  it("survives an empty user agent", () => {
    const info = describeClient("8.8.8.8", "");
    expect(info.device.browser).toBe("Unknown browser");
    expect(info.device.type).toBe("desktop");
  });

  it("truncates very long user agents", () => {
    expect(describeClient("8.8.8.8", "x".repeat(2000)).userAgent.length).toBe(500);
  });
});

describe("pickClientIp", () => {
  const headers = (h: Record<string, string>) => (n: string) => h[n.toLowerCase()];

  it("uses Express's answer when no header is configured", () => {
    expect(pickClientIp(headers({ "cf-connecting-ip": "8.8.8.8" }), "10.0.0.5")).toBe("10.0.0.5");
  });

  it("uses the configured header, taking the first address of a list", () => {
    expect(pickClientIp(headers({ "cf-connecting-ip": "8.8.8.8" }), "10.0.0.5", "cf-connecting-ip")).toBe("8.8.8.8");
    expect(pickClientIp(headers({ "x-forwarded-for": "8.8.4.4, 10.1.1.1" }), "10.0.0.5", "x-forwarded-for")).toBe("8.8.4.4");
  });

  it("ignores a missing or invalid header value", () => {
    expect(pickClientIp(headers({}), "10.0.0.5", "cf-connecting-ip")).toBe("10.0.0.5");
    expect(pickClientIp(headers({ "cf-connecting-ip": "not-an-ip" }), "10.0.0.5", "cf-connecting-ip")).toBe("10.0.0.5");
  });
});
