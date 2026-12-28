import { NextResponse } from "next/server";
import type { AuthUser } from "@/lib/auth";
import { toStructuredErrorResponse } from "@/lib/http";

export function createMeHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUserAndLoadStorefront: (authUser: AuthUser) => Promise<{
    user: { id: string; name: string; loginPhone: string | null };
    storefront: unknown | null;
  }>;
}) {
  return async function GET() {
    try {
      const authUser = await deps.getAuthUser();
      if (!authUser) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      }

      const data = await deps.upsertUserAndLoadStorefront(authUser);
      return NextResponse.json(data, {
        status: 200,
        headers: { "Cache-Control": "private, no-store" },
      });
    } catch (err) {
      return toStructuredErrorResponse(err);
    }
  };
}
