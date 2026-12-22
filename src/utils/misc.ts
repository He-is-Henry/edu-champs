import { isValidObjectId } from "mongoose";
import { z } from "zod";
import { notFound } from "./httpError";

/** Throws 404 for malformed ids so routes never leak Mongoose CastErrors. */
export function oid(id: unknown, what = "Resource"): string {
  if (typeof id !== "string" || !isValidObjectId(id)) throw notFound(`${what} not found`);
  return id;
}

export const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function slugify(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}
