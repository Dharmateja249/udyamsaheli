import { NextResponse } from "next/server";

export function createHealthHandler(deps: { pingDb: () => Promise<boolean> }) {
  return async function GET() {
    try {
      await deps.pingDb();
      return NextResponse.json(
        { ok: true, service: "udyamsaheli", db: "ok" },
        { status: 200 }
      );
    } catch {
      return NextResponse.json(
        { ok: false, service: "udyamsaheli", db: "error" },
        { status: 503 }
      );
    }
  };
}
