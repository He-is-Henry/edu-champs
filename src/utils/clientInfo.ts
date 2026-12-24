import type { Request } from "express";
import { isIP } from "node:net";
import { env } from "../config/env";
import geoip from "geoip-lite";
import { UAParser } from "ua-parser-js";

export interface ClientInfo {
  ip: string;
  userAgent: string;
  device: { browser: string; os: string; type: string };
  location: { country?: string; region?: string; city?: string; label: string };
}

export function normalizeIp(raw: string | undefined): string {
  if (!raw) return "unknown";
  let ip = raw.trim();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip === "::1") ip = "127.0.0.1";
  return ip;
}

export function isPrivateIp(ip: string) {
  return (
    ip === "127.0.0.1" ||
    ip === "unknown" ||
    ip.startsWith("10.") ||
    ip.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    ip.startsWith("fc") ||
    ip.startsWith("fd") ||
    ip.startsWith("fe80")
  );
}

export function describeClient(rawIp: string | undefined, userAgent = ""): ClientInfo {
  const ip = normalizeIp(rawIp);

  const ua = new UAParser(userAgent).getResult();
  const device = {
    browser: [ua.browser.name, ua.browser.major].filter(Boolean).join(" ") || "Unknown browser",
    os: [ua.os.name, ua.os.version].filter(Boolean).join(" ") || "Unknown OS",
    type: ua.device.type ?? "desktop", // ua-parser leaves type empty for desktops
  };

  let location: ClientInfo["location"] = { label: "Unknown location" };
  if (ip === "127.0.0.1") {
    location = { label: "This computer (local)" };
  } else if (isPrivateIp(ip)) {
    // In production this almost always means the server is behind a proxy and TRUST_PROXY isn't set
    location = { label: "Private network" };
  } else {
    const geo = geoip.lookup(ip);
    if (geo) {
      location = {
        country: geo.country || undefined,
        region: geo.region || undefined,
        city: geo.city || undefined,
        label: [geo.city, geo.region, geo.country].filter(Boolean).join(", ") || "Unknown location",
      };
    }
  }

  return { ip, userAgent: userAgent.slice(0, 500), device, location };
}

/**
 * The visitor's address. Normally Express works it out from TRUST_PROXY. Some hosts put the real address in a
 * dedicated header instead (set CLIENT_IP_HEADER to its name, e.g. cf-connecting-ip). A header value is only
 * used when it is a valid address; otherwise we fall back to what Express worked out.
 */
export function pickClientIp(getHeader: (name: string) => string | undefined, expressIp: string | undefined, headerName?: string) {
  if (headerName) {
    const first = getHeader(headerName)?.split(",")[0]?.trim();
    if (first && isIP(first)) return first;
  }
  return expressIp;
}

export function clientIp(req: Request) {
  return pickClientIp((n) => req.get(n), req.ip ?? req.socket.remoteAddress, env.CLIENT_IP_HEADER);
}

export function getClientInfo(req: Request): ClientInfo {
  return describeClient(clientIp(req), req.get("user-agent") ?? "");
}
