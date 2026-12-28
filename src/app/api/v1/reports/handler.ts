import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthUser } from "@/lib/auth";
import { stripInvisibleUnicode } from "@/lib/domain";
import { toStructuredErrorResponse } from "@/lib/http";

const cleanText = (min: number, max: number) =>
  z
    .string()
    .transform((s) => stripInvisibleUnicode(s).trim())
    .pipe(z.string().min(min).max(max));

const CreateReportSchema = z
  .object({
    targetType: z.enum(["STOREFRONT", "USER"]),
    targetId: cleanText(1, 120),
    reason: cleanText(5, 500),
  })
  .strip();

function isPrismaUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export interface CreatedReportRecord {
  id: string;
  [key: string]: unknown;
}

export function createReportsHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string; deletedAt?: Date | null }>;
  consumeReportQuota?: (userId: string) => Promise<boolean>;
  targetExists: (targetType: "STOREFRONT" | "USER", targetId: string) => Promise<boolean>;
  createReport?: (input: {
    reporterId: string;
    targetType: "STOREFRONT" | "USER";
    targetId: string;
    reason: string;
  }) => Promise<CreatedReportRecord>;
  insertReport?: (input: {
    reporterId: string;
    targetType: "STOREFRONT" | "USER";
    targetId: string;
    reason: string;
  }) => Promise<CreatedReportRecord>;
  notifyAdminOnReport?: (input: {
    reportId: string;
    targetType: "STOREFRONT" | "USER";
    targetId: string;
    reason: string;
    reporterId: string;
  }) => Promise<void>;
}) {
  return {
    async POST(request: Request) {
      try {
        const authUser = await deps.getAuthUser();
        if (!authUser) {
          return NextResponse.json({ error: "Authentication required" }, { status: 401 });
        }

        const user = await deps.upsertUser(authUser);
        if (user.deletedAt) {
          return NextResponse.json(
            { error: "Account has been deactivated" },
            { status: 403 }
          );
        }

        let rawJson: unknown;
        try {
          rawJson = await request.json();
        } catch {
          return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
        }

        const parsed = CreateReportSchema.safeParse(rawJson);
        if (!parsed.success) {
          return NextResponse.json(
            { error: parsed.error.issues[0]?.message || "Invalid report payload" },
            { status: 400 }
          );
        }

        if (deps.consumeReportQuota) {
          const allowed = await deps.consumeReportQuota(user.id);
          if (!allowed) {
            return NextResponse.json(
              { error: "Too many reports submitted. Please try again later." },
              { status: 429 }
            );
          }
        }

        const { targetType, targetId, reason } = parsed.data;
        const exists = await deps.targetExists(targetType, targetId);
        if (!exists) {
          return NextResponse.json(
            { error: "Reported target not found" },
            { status: 404 }
          );
        }

        const persistReport = deps.createReport ?? deps.insertReport;
        if (!persistReport) {
          throw new Error("createReport dependency is required");
        }

        let report: CreatedReportRecord;
        try {
          report = await persistReport({
            reporterId: user.id,
            targetType,
            targetId,
            reason,
          });
        } catch (err) {
          if (isPrismaUniqueViolation(err)) {
            return NextResponse.json(
              { error: "You have already reported this item" },
              { status: 409 }
            );
          }
          throw err;
        }

        if (deps.notifyAdminOnReport) {
          try {
            await deps.notifyAdminOnReport({
              reportId: report.id,
              targetType,
              targetId,
              reason,
              reporterId: user.id,
            });
          } catch {
            // Best-effort notification never blocks report submission
          }
        }

        return NextResponse.json({ report }, { status: 201 });
      } catch (err) {
        return toStructuredErrorResponse(err);
      }
    },
  };
}
