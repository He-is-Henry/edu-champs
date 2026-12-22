import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { env } from "../config/env";
import { HttpError } from "../utils/httpError";

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: { message: "Route not found", code: "NOT_FOUND" } });
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { message: err.message, code: err.code } });
  }
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: {
        message: "Validation failed",
        code: "VALIDATION_ERROR",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    });
  }
  const e = err as { code?: number; name?: string; type?: string };
  if (e?.code === 11000) {
    return res
      .status(409)
      .json({ error: { message: "That record already exists", code: "DUPLICATE" } });
  }
  if (e?.name === "CastError") {
    return res.status(400).json({ error: { message: "Invalid id or value", code: "BAD_REQUEST" } });
  }
  if (e?.type === "entity.parse.failed") {
    return res.status(400).json({ error: { message: "Invalid JSON body", code: "BAD_REQUEST" } });
  }
  if (env.NODE_ENV !== "test") console.error(err);
  return res.status(500).json({ error: { message: "Something went wrong", code: "INTERNAL" } });
}
