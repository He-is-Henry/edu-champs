export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, code = "BAD_REQUEST") => new HttpError(400, msg, code);
export const unauthorized = (msg = "Authentication required", code = "UNAUTHENTICATED") =>
  new HttpError(401, msg, code);
export const forbidden = (msg = "You do not have access to this", code = "FORBIDDEN") =>
  new HttpError(403, msg, code);
export const notFound = (msg = "Not found", code = "NOT_FOUND") => new HttpError(404, msg, code);
export const conflict = (msg: string, code = "CONFLICT") => new HttpError(409, msg, code);
