import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthUser } from "@/lib/auth";
import { stripInvisibleUnicode } from "@/lib/domain";
import { toStructuredErrorResponse } from "@/lib/http";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

const cleanText = (min: number, max: number) =>
  z
    .string()
    .transform((s) => stripInvisibleUnicode(s).trim())
    .pipe(z.string().min(min).max(max));

const ModerationSchema = z
  .object({
    status: z.enum(["OPEN", "RESOLVED"]).optional(),
    hideWorkPhotoId: cleanText(1, 120).optional(),
    isHidden: z.boolean().optional(),
    storefrontActive: z.boolean().optional(),
  })
  .strip()
  .refine(
    (d) =>
      d.status !== undefined ||
      d.hideWorkPhotoId !== undefined ||
      d.storefrontActive !== undefined,
    { message: "Provide at least one moderation action" }
  )
  .refine((d) => !(d.isHidden !== undefined && !d.hideWorkPhotoId), {
    message: "hideWorkPhotoId is required when setting isHidden",
  });

function jsonNoStore(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function isPrismaNotFoundError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2025"
  );
}

export interface TargetStorefrontInfo {
  id: string;
  slug: string;
  isActive: boolean;
}

export interface WorkPhotoModerationInfo {
  id: string;
  storefrontId: string;
  isHidden: boolean;
  storefront: { id: string; slug: string };
}

export interface ModerationResult {
  report: unknown;
  moderatedWorkPhoto: { id: string; isHidden: boolean } | null;
  moderatedStorefront: { id: string; slug: string; isActive: boolean } | null;
}

export function createAdminReportItemHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  isAdmin: (clerkUserId: string) => boolean;
  getReportById: (id: string) => Promise<{
    id: string;
    targetType: "STOREFRONT" | "USER";
    targetId: string;
    status: "OPEN" | "RESOLVED";
  } | null>;
  getStorefrontById: (id: string) => Promise<TargetStorefrontInfo | null>;
  getUserWithStorefrontById: (id: string) => Promise<{
    id: string;
    storefront: TargetStorefrontInfo | null;
  } | null>;
  getWorkPhotoById: (id: string) => Promise<WorkPhotoModerationInfo | null>;
  applyModeration: (input: {
    reportId: string;
    status?: "OPEN" | "RESOLVED";
    storefrontId?: string;
    storefrontActive?: boolean;
    workPhotoId?: string;
    isHidden?: boolean;
  }) => Promise<ModerationResult>;
  revalidateStore: (slug: string) => void;
}) {
  return {
    async PATCH(request: Request, reportId: string) {
      try {
        const authUser = await deps.getAuthUser();
        if (!authUser) {
          return jsonNoStore({ error: "Authentication required" }, 401);
        }

        if (!deps.isAdmin(authUser.clerkUserId)) {
          return jsonNoStore({ error: "Forbidden" }, 403);
        }

        let rawJson: unknown;
        try {
          rawJson = await request.json();
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload" }, 400);
        }

        const parsed = ModerationSchema.safeParse(rawJson);
        if (!parsed.success) {
          return jsonNoStore(
            { error: parsed.error.issues[0]?.message || "Invalid moderation payload" },
            400
          );
        }

        const cleanReportId = stripInvisibleUnicode(reportId).trim();
        if (!cleanReportId) {
          return jsonNoStore({ error: "Report not found" }, 404);
        }

        const report = await deps.getReportById(cleanReportId);
        if (!report) {
          return jsonNoStore({ error: "Report not found" }, 404);
        }

        const data = parsed.data;
        const needsStorefront =
          data.storefrontActive !== undefined || data.hideWorkPhotoId !== undefined;

        let targetStorefront: TargetStorefrontInfo | null = null;
        if (needsStorefront) {
          if (report.targetType === "STOREFRONT") {
            targetStorefront = await deps.getStorefrontById(report.targetId);
            if (!targetStorefront) {
              return jsonNoStore({ error: "Target storefront not found" }, 404);
            }
          } else {
            const targetUser = await deps.getUserWithStorefrontById(report.targetId);
            if (!targetUser) {
              return jsonNoStore({ error: "Target user not found" }, 404);
            }
            if (!targetUser.storefront) {
              return jsonNoStore(
                { error: "Reported user does not own a storefront" },
                404
              );
            }
            targetStorefront = targetUser.storefront;
          }
        }

        const affectedSlugs = new Set<string>();
        let effectiveHidden: boolean | undefined;

        if (data.hideWorkPhotoId !== undefined) {
          const photo = await deps.getWorkPhotoById(data.hideWorkPhotoId);
          if (!photo) {
            return jsonNoStore({ error: "Work photo not found" }, 404);
          }
          if (targetStorefront && photo.storefrontId !== targetStorefront.id) {
            return jsonNoStore(
              { error: "Work photo does not belong to the reported storefront" },
              400
            );
          }
          effectiveHidden = data.isHidden ?? true;
          affectedSlugs.add(photo.storefront.slug);
        }

        if (data.storefrontActive !== undefined && targetStorefront) {
          affectedSlugs.add(targetStorefront.slug);
        }

        let result: ModerationResult;
        try {
          result = await deps.applyModeration({
            reportId: report.id,
            status: data.status,
            storefrontId:
              data.storefrontActive !== undefined ? targetStorefront?.id : undefined,
            storefrontActive: data.storefrontActive,
            workPhotoId: data.hideWorkPhotoId,
            isHidden: effectiveHidden,
          });
        } catch (err) {
          if (isPrismaNotFoundError(err)) {
            return jsonNoStore(
              { error: "Report or moderation target not found" },
              404
            );
          }
          throw err;
        }

        for (const slug of affectedSlugs) {
          deps.revalidateStore(slug);
        }

        return jsonNoStore(
          {
            report: result.report,
            moderatedWorkPhoto: result.moderatedWorkPhoto,
            moderatedStorefront: result.moderatedStorefront,
          },
          200
        );
      } catch (err) {
        const errRes = toStructuredErrorResponse(err);
        errRes.headers.set("Cache-Control", "private, no-store");
        return errRes;
      }
    },
  };
}
