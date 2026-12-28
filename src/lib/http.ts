import { NextResponse } from "next/server";

export class AccountDeactivatedError extends Error {
  constructor(message = "Account has been deactivated") {
    super(message);
    this.name = "AccountDeactivatedError";
  }
}

export function toStructuredErrorResponse(
  err: unknown,
  fallbackMessage = "Service temporarily unavailable. Please try again."
) {
  if (err instanceof AccountDeactivatedError) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  return NextResponse.json({ error: fallbackMessage }, { status: 503 });
}
