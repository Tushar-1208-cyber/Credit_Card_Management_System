import { NextResponse } from "next/server";

/** Domain error with an HTTP status. Routes map these to JSON responses. */
export class AppError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AppError";
    this.status = status;
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super(400, message);
    this.name = "ValidationError";
  }
}

/** Business-rule failure (e.g. over-limit purchase, invalid transition). Use 422 semantics via 400 body. */
export class BusinessError extends AppError {
  constructor(message: string) {
    super(422, message);
    this.name = "BusinessError";
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(404, message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(409, message);
    this.name = "ConflictError";
  }
}

/**
 * Map a PostgreSQL error to a safe domain error, or return null if the
 * error is not a known constraint violation. Never leaks raw DB text.
 * - 23505 unique violation -> 409
 * - 23503 foreign key violation -> 400 (referenced record does not exist)
 * - 23514 check violation -> 400
 * - 22P02 invalid text representation -> 400
 */
export function mapPgError(error: unknown): AppError | null {
  if (!error || typeof error !== "object") return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string") return null;
  switch (code) {
    case "23505":
      return new ConflictError("A record with the same unique value already exists.");
    case "23503":
      return new ValidationError("Referenced record does not exist.");
    case "23514":
    case "22P02":
      return new ValidationError("Invalid value.");
    default:
      return null;
  }
}

/** Convert any thrown error to a safe JSON response. Unknown errors become a generic 500. */
export function errorResponse(error: unknown, fallbackMessage: string): NextResponse {
  if (error instanceof AppError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  const mapped = mapPgError(error);
  if (mapped) {
    return NextResponse.json({ error: mapped.message }, { status: mapped.status });
  }
  // Server-side log only. The client never sees internal error text.
  console.error(fallbackMessage, error instanceof Error ? error.message : "unknown error");
  return NextResponse.json({ error: fallbackMessage }, { status: 500 });
}
