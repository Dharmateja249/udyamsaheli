import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthUser } from "@/lib/auth";
import { toStructuredErrorResponse } from "@/lib/http";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const StatusFilterSchema = z.enum(["OPEN", "RESOLVED"]);

function jsonNoStore(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

export function createAdminReportsHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  isAdmin: (clerkUserId: string) => boolean;
  listReports: (status?: "OPEN" | "RESOLVED") => Promise<unknown[]>;
}) {
  return {
    async GET(request: Request) {
      try {
        const authUser = await deps.getAuthUser();
        if (!authUser) {
          return jsonNoStore({ error: "Authentication required" }, 401);
        }

        if (!deps.isAdmin(authUser.clerkUserId)) {
          return jsonNoStore({ error: "Forbidden" }, 403);
        }

        const url = new URL(request.url);
        const rawStatus = url.searchParams.get("status");
        let statusFilter: "OPEN" | "RESOLVED" | undefined;
        if (rawStatus !== null) {
          const parsed = StatusFilterSchema.safeParse(rawStatus);
          if (!parsed.success) {
            return jsonNoStore({ error: "Invalid status filter" }, 400);
          }
          statusFilter = parsed.data;
        }

        const reports = await deps.listReports(statusFilter);
        return jsonNoStore({ reports }, 200);
      } catch (err) {
        const errRes = toStructuredErrorResponse(err);
        errRes.headers.set("Cache-Control", "private, no-store");
        return errRes;
      }
    },
  };
}
