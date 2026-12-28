import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createReportsHandler } from "@/app/api/v1/reports/handler";
import { createAdminReportsHandler } from "@/app/api/v1/admin/reports/handler";
import { createAdminReportItemHandler } from "@/app/api/v1/admin/reports/[id]/handler";
import { isAdminClerkId } from "@/lib/admin";
import { AccountDeactivatedError } from "@/lib/http";
import { getOpaqueSellerFolder } from "@/lib/media";
import {
  toPublicStorefrontDto,
  type StorefrontRecordForPublicDto,
} from "@/lib/public-storefront";

const ROOT = process.cwd();
const USER_1_FOLDER = getOpaqueSellerFolder("user_1");
const SAMPLE_UUID = "11111111-1111-1111-1111-111111111111";

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

const reporterAuth = async () => ({
  clerkUserId: "clk_buyer_1",
  name: "Asha",
  verifiedPhone: "+919876543210",
});

const adminAuth = async () => ({
  clerkUserId: "user_123",
  name: "Admin",
  verifiedPhone: "+919811112222",
});

const nonAdminSpoofAuth = async () => ({
  clerkUserId: "user_12",
  name: "Spoof",
  verifiedPhone: "+919811113333",
});

function makePublicRecord(overrides?: Partial<StorefrontRecordForPublicDto>): StorefrontRecordForPublicDto {
  return {
    id: "sf_1",
    slug: "meera-rasoi",
    name: "Meera's Rasoi",
    category: "FOOD_SPICES",
    locationVisibility: "HOME_BASED",
    locality: "Malviya Nagar, Jaipur",
    landmark: "Behind Central Park",
    pincode: "302017",
    fullAddress: "Flat 402, Shanti Residency",
    acceptingOrders: true,
    acceptsBulkOrders: false,
    bulkOrderNote: null,
    paymentPolicy: "FULL_ON_PICKUP",
    advancePercent: null,
    upiId: null,
    fssaiNumber: "12345678901234",
    coverImageKey: `sellers/${USER_1_FOLDER}/cover/${SAMPLE_UUID}.jpg`,
    description: "Homemade pickles",
    isActive: true,
    products: [],
    workPhotos: [
      {
        id: "wp_1",
        imageKey: `sellers/${USER_1_FOLDER}/gallery/${SAMPLE_UUID}.webp`,
        caption: "Gift basket",
        isHidden: false,
      },
      {
        id: "wp_2",
        imageKey: `sellers/${USER_1_FOLDER}/gallery/22222222-2222-2222-2222-222222222222.webp`,
        caption: "Packaging table",
        isHidden: false,
      },
    ],
    ...overrides,
  };
}

describe("Slice 1b: Reports Submission, Admin Moderation & Legal/Footer Contracts", () => {
  describe("1. POST /api/v1/reports auth, validation, target checks & deduplication", () => {
    it("returns 401 when unauthenticated and 403 when user is deactivated", async () => {
      const unauthHandler = createReportsHandler({
        getAuthUser: async () => null,
        upsertUser: vi.fn(),
        targetExists: vi.fn(),
        createReport: vi.fn(),
      });
      const unauthRes = await unauthHandler.POST(
        new Request("http://localhost/api/v1/reports", {
          method: "POST",
          body: JSON.stringify({ targetType: "STOREFRONT", targetId: "sf_1", reason: "Bad listing" }),
        })
      );
      expect(unauthRes.status).toBe(401);

      const errDeactivatedHandler = createReportsHandler({
        getAuthUser: reporterAuth,
        upsertUser: async () => {
          throw new AccountDeactivatedError();
        },
        targetExists: vi.fn(),
        createReport: vi.fn(),
      });
      expect(
        (
          await errDeactivatedHandler.POST(
            new Request("http://localhost/api/v1/reports", { method: "POST", body: "{}" })
          )
        ).status
      ).toBe(403);

      const softDeletedHandler = createReportsHandler({
        getAuthUser: reporterAuth,
        upsertUser: async () => ({ id: "usr_1", deletedAt: new Date("2026-12-01T00:00:00Z") }),
        targetExists: vi.fn(),
        createReport: vi.fn(),
      });
      expect(
        (
          await softDeletedHandler.POST(
            new Request("http://localhost/api/v1/reports", { method: "POST", body: "{}" })
          )
        ).status
      ).toBe(403);
    });

    it("rejects bad JSON, invalid targetType, invisible-only targetId, and out-of-bounds reason (D4-04)", async () => {
      const targetExists = vi.fn();
      const handler = createReportsHandler({
        getAuthUser: reporterAuth,
        upsertUser: async () => ({ id: "usr_1", deletedAt: null }),
        targetExists,
        createReport: vi.fn(),
      });

      const badJsonRes = await handler.POST(
        new Request("http://localhost/api/v1/reports", {
          method: "POST",
          body: "{not-json",
        })
      );
      expect(badJsonRes.status).toBe(400);

      const badPayloads = [
        { targetType: "PRODUCT", targetId: "p_1", reason: "Valid reason length" },
        { targetType: "STOREFRONT", targetId: "\u200B\uFEFF   ", reason: "Valid reason length" },
        { targetType: "STOREFRONT", targetId: "sf_1", reason: "\u200B\u202E abcd" },
        { targetType: "STOREFRONT", targetId: "sf_1", reason: "x".repeat(501) },
      ];

      for (const payload of badPayloads) {
        const res = await handler.POST(
          new Request("http://localhost/api/v1/reports", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          })
        );
        expect(res.status).toBe(400);
      }
      expect(targetExists).not.toHaveBeenCalled();
    });

    it("strips invisible Unicode & extra fields, and returns 404 when STOREFRONT or USER target is missing", async () => {
      const createReport = vi.fn();
      const notifyAdminOnReport = vi.fn();
      const targetExists = vi.fn().mockResolvedValue(false);
      const handler = createReportsHandler({
        getAuthUser: reporterAuth,
        upsertUser: async () => ({ id: "usr_1", deletedAt: null }),
        targetExists,
        createReport,
        notifyAdminOnReport,
      });

      const res = await handler.POST(
        new Request("http://localhost/api/v1/reports", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            targetType: "USER",
            targetId: "\u200Busr_missing\uFEFF",
            reason: "Suspected spam account",
            status: "RESOLVED",
          }),
        })
      );
      expect(res.status).toBe(404);
      expect(targetExists).toHaveBeenCalledWith("USER", "usr_missing");
      expect(createReport).not.toHaveBeenCalled();
      expect(notifyAdminOnReport).not.toHaveBeenCalled();
    });

    it("returns 409 on duplicate (reporterId, targetType, targetId) P2002 without notifying", async () => {
      const notifyAdminOnReport = vi.fn();
      const handler = createReportsHandler({
        getAuthUser: reporterAuth,
        upsertUser: async () => ({ id: "usr_1", deletedAt: null }),
        targetExists: async () => true,
        createReport: async () => {
          const err = new Error("Unique constraint failed") as Error & { code: string };
          err.code = "P2002";
          throw err;
        },
        notifyAdminOnReport,
      });

      const res = await handler.POST(
        new Request("http://localhost/api/v1/reports", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            targetType: "STOREFRONT",
            targetId: "sf_1",
            reason: "Duplicate report attempt",
          }),
        })
      );
      expect(res.status).toBe(409);
      expect(notifyAdminOnReport).not.toHaveBeenCalled();
    });

    it("returns 201 { report } for sanitized input even if notifyAdminOnReport fails (D3-01)", async () => {
      const createReport = vi.fn().mockResolvedValue({
        id: "rep_1",
        reporterId: "usr_1",
        targetType: "STOREFRONT",
        targetId: "sf_1",
        reason: "Address visible in gallery",
        status: "OPEN",
      });
      const notifyAdminOnReport = vi.fn().mockRejectedValue(new Error("Webhook unreachable"));

      const handler = createReportsHandler({
        getAuthUser: reporterAuth,
        upsertUser: async () => ({ id: "usr_1", deletedAt: null }),
        targetExists: async () => true,
        createReport,
        notifyAdminOnReport,
      });

      const res = await handler.POST(
        new Request("http://localhost/api/v1/reports", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            targetType: "STOREFRONT",
            targetId: "  \u200Bsf_1  ",
            reason: " \u202EAddress visible in gallery\uFEFF ",
            extraField: "ignored",
          }),
        })
      );

      expect(res.status).toBe(201);
      expect(createReport).toHaveBeenCalledWith({
        reporterId: "usr_1",
        targetType: "STOREFRONT",
        targetId: "sf_1",
        reason: "Address visible in gallery",
      });
      expect(notifyAdminOnReport).toHaveBeenCalledTimes(1);
      expect(await res.json()).toEqual({
        report: expect.objectContaining({ id: "rep_1", status: "OPEN" }),
      });
    });

    it("returns structured 503 JSON on unexpected DB error", async () => {
      const handler = createReportsHandler({
        getAuthUser: reporterAuth,
        upsertUser: async () => {
          throw new Error("DB connection dropped");
        },
        targetExists: vi.fn(),
        createReport: vi.fn(),
      });

      const res = await handler.POST(
        new Request("http://localhost/api/v1/reports", {
          method: "POST",
          body: JSON.stringify({ targetType: "STOREFRONT", targetId: "sf_1", reason: "Valid reason" }),
        })
      );
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({
        error: "Service temporarily unavailable. Please try again.",
      });
    });
  });

  describe("2. GET /api/v1/admin/reports auth, filter validation & Cache-Control (D2-11, D2-12)", () => {
    it("enforces 401/403 (including substring spoof user_12) with private, no-store headers", async () => {
      const listReports = vi.fn();

      const unauthHandler = createAdminReportsHandler({
        getAuthUser: async () => null,
        isAdmin: (id) => isAdminClerkId(id, "user_123"),
        listReports,
      });
      const unauthRes = await unauthHandler.GET(new Request("http://localhost/api/v1/admin/reports"));
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("Cache-Control")).toBe("private, no-store");

      const spoofHandler = createAdminReportsHandler({
        getAuthUser: nonAdminSpoofAuth,
        isAdmin: (id) => isAdminClerkId(id, "user_123"),
        listReports,
      });
      const spoofRes = await spoofHandler.GET(new Request("http://localhost/api/v1/admin/reports"));
      expect(spoofRes.status).toBe(403);
      expect(spoofRes.headers.get("Cache-Control")).toBe("private, no-store");
      expect(listReports).not.toHaveBeenCalled();
    });

    it("validates ?status= filter (400 invalid, 200 valid/omitted) and returns 503 on DB error", async () => {
      const listReports = vi.fn().mockResolvedValue([{ id: "rep_1", status: "OPEN" }]);
      const handler = createAdminReportsHandler({
        getAuthUser: adminAuth,
        isAdmin: (id) => isAdminClerkId(id, "user_123"),
        listReports,
      });

      for (const badQs of ["?status=INVALID", "?status=open", "?status="]) {
        const res = await handler.GET(new Request(`http://localhost/api/v1/admin/reports${badQs}`));
        expect(res.status).toBe(400);
        expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      }
      expect(listReports).not.toHaveBeenCalled();

      const allRes = await handler.GET(new Request("http://localhost/api/v1/admin/reports"));
      expect(allRes.status).toBe(200);
      expect(allRes.headers.get("Cache-Control")).toBe("private, no-store");
      expect(listReports).toHaveBeenLastCalledWith(undefined);

      const openRes = await handler.GET(new Request("http://localhost/api/v1/admin/reports?status=OPEN"));
      expect(openRes.status).toBe(200);
      expect(listReports).toHaveBeenLastCalledWith("OPEN");

      const resolvedRes = await handler.GET(
        new Request("http://localhost/api/v1/admin/reports?status=RESOLVED")
      );
      expect(resolvedRes.status).toBe(200);
      expect(listReports).toHaveBeenLastCalledWith("RESOLVED");

      const failingHandler = createAdminReportsHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        listReports: async () => {
          throw new Error("Query timeout");
        },
      });
      const errRes = await failingHandler.GET(new Request("http://localhost/api/v1/admin/reports"));
      expect(errRes.status).toBe(503);
      expect(errRes.headers.get("Cache-Control")).toBe("private, no-store");
    });
  });

  describe("3. PATCH /api/v1/admin/reports/[id] moderation, cross-store guard & cache invalidation", () => {
    it("enforces 401/403 and 400 validation guards", async () => {
      const applyModeration = vi.fn();
      const baseDeps = {
        getAuthUser: adminAuth,
        isAdmin: (id: string) => isAdminClerkId(id, "user_123"),
        getReportById: vi.fn(),
        getStorefrontById: vi.fn(),
        getUserWithStorefrontById: vi.fn(),
        getWorkPhotoById: vi.fn(),
        applyModeration,
        revalidateStore: vi.fn(),
      };

      const unauthRes = await createAdminReportItemHandler({
        ...baseDeps,
        getAuthUser: async () => null,
      }).PATCH(new Request("http://localhost/api/v1/admin/reports/rep_1", { method: "PATCH", body: "{}" }), "rep_1");
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("Cache-Control")).toBe("private, no-store");

      const spoofRes = await createAdminReportItemHandler({
        ...baseDeps,
        getAuthUser: nonAdminSpoofAuth,
      }).PATCH(new Request("http://localhost/api/v1/admin/reports/rep_1", { method: "PATCH", body: "{}" }), "rep_1");
      expect(spoofRes.status).toBe(403);
      expect(spoofRes.headers.get("Cache-Control")).toBe("private, no-store");

      const handler = createAdminReportItemHandler(baseDeps);
      const badBodies = [
        "{invalid",
        JSON.stringify({}),
        JSON.stringify({ status: "CLOSED" }),
        JSON.stringify({ isHidden: true }),
        JSON.stringify({ hideWorkPhotoId: "\u200B   " }),
      ];
      for (const body of badBodies) {
        const res = await handler.PATCH(
          new Request("http://localhost/api/v1/admin/reports/rep_1", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body,
          }),
          "rep_1"
        );
        expect(res.status).toBe(400);
        expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      }
      expect(applyModeration).not.toHaveBeenCalled();
    });

    it("returns 404 for missing report/target/photo or P2025, and 400 for cross-storefront photo mismatch", async () => {
      const revalidateStore = vi.fn();
      const applyModeration = vi.fn();

      const missingReportRes = await createAdminReportItemHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        getReportById: async () => null,
        getStorefrontById: vi.fn(),
        getUserWithStorefrontById: vi.fn(),
        getWorkPhotoById: vi.fn(),
        applyModeration,
        revalidateStore,
      }).PATCH(
        new Request("http://localhost/api/v1/admin/reports/missing", {
          method: "PATCH",
          body: JSON.stringify({ status: "RESOLVED" }),
        }),
        "missing"
      );
      expect(missingReportRes.status).toBe(404);

      const userWithoutStoreRes = await createAdminReportItemHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        getReportById: async () => ({
          id: "rep_u1",
          targetType: "USER",
          targetId: "usr_2",
          status: "OPEN",
        }),
        getStorefrontById: vi.fn(),
        getUserWithStorefrontById: async () => ({ id: "usr_2", storefront: null }),
        getWorkPhotoById: vi.fn(),
        applyModeration,
        revalidateStore,
      }).PATCH(
        new Request("http://localhost/api/v1/admin/reports/rep_u1", {
          method: "PATCH",
          body: JSON.stringify({ storefrontActive: false }),
        }),
        "rep_u1"
      );
      expect(userWithoutStoreRes.status).toBe(404);

      const crossStoreRes = await createAdminReportItemHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        getReportById: async () => ({
          id: "rep_1",
          targetType: "STOREFRONT",
          targetId: "sf_1",
          status: "OPEN",
        }),
        getStorefrontById: async () => ({ id: "sf_1", slug: "meera-rasoi", isActive: true }),
        getUserWithStorefrontById: vi.fn(),
        getWorkPhotoById: async () => ({
          id: "wp_other",
          storefrontId: "sf_other",
          isHidden: false,
          storefront: { id: "sf_other", slug: "other-shop" },
        }),
        applyModeration,
        revalidateStore,
      }).PATCH(
        new Request("http://localhost/api/v1/admin/reports/rep_1", {
          method: "PATCH",
          body: JSON.stringify({ hideWorkPhotoId: "wp_other" }),
        }),
        "rep_1"
      );
      expect(crossStoreRes.status).toBe(400);

      const p2025Res = await createAdminReportItemHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        getReportById: async () => ({
          id: "rep_1",
          targetType: "STOREFRONT",
          targetId: "sf_1",
          status: "OPEN",
        }),
        getStorefrontById: vi.fn(),
        getUserWithStorefrontById: vi.fn(),
        getWorkPhotoById: vi.fn(),
        applyModeration: async () => {
          const err = new Error("Record not found") as Error & { code: string };
          err.code = "P2025";
          throw err;
        },
        revalidateStore,
      }).PATCH(
        new Request("http://localhost/api/v1/admin/reports/rep_1", {
          method: "PATCH",
          body: JSON.stringify({ status: "RESOLVED" }),
        }),
        "rep_1"
      );
      expect(p2025Res.status).toBe(404);
      expect(revalidateStore).not.toHaveBeenCalled();
    });

    it("moderates WorkPhoto.isHidden and Storefront.isActive, deduplicates revalidateStore, and hides data in PublicStorefrontDto", async () => {
      const revalidateStore = vi.fn();
      const applyModeration = vi.fn().mockResolvedValue({
        report: { id: "rep_1", status: "RESOLVED" },
        moderatedWorkPhoto: { id: "wp_1", isHidden: true },
        moderatedStorefront: { id: "sf_1", slug: "meera-rasoi", isActive: false },
      });

      const handler = createAdminReportItemHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        getReportById: async () => ({
          id: "rep_1",
          targetType: "STOREFRONT",
          targetId: "sf_1",
          status: "OPEN",
        }),
        getStorefrontById: async () => ({ id: "sf_1", slug: "meera-rasoi", isActive: true }),
        getUserWithStorefrontById: vi.fn(),
        getWorkPhotoById: async () => ({
          id: "wp_1",
          storefrontId: "sf_1",
          isHidden: false,
          storefront: { id: "sf_1", slug: "meera-rasoi" },
        }),
        applyModeration,
        revalidateStore,
      });

      const res = await handler.PATCH(
        new Request("http://localhost/api/v1/admin/reports/rep_1", {
          method: "PATCH",
          body: JSON.stringify({
            status: "RESOLVED",
            hideWorkPhotoId: "wp_1",
            storefrontActive: false,
          }),
        }),
        "rep_1"
      );

      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(applyModeration).toHaveBeenCalledWith({
        reportId: "rep_1",
        status: "RESOLVED",
        storefrontId: "sf_1",
        storefrontActive: false,
        workPhotoId: "wp_1",
        isHidden: true,
      });
      // Deduplicated: called once for meera-rasoi even though both photo and storefront changed
      expect(revalidateStore).toHaveBeenCalledTimes(1);
      expect(revalidateStore).toHaveBeenCalledWith("meera-rasoi");

      const body = await res.json();
      expect(body).toEqual({
        report: { id: "rep_1", status: "RESOLVED" },
        moderatedWorkPhoto: { id: "wp_1", isHidden: true },
        moderatedStorefront: { id: "sf_1", slug: "meera-rasoi", isActive: false },
      });

      // Verify DTO integration: hidden photo excluded; inactive storefront returns null
      const recordWithHiddenPhoto = makePublicRecord({
        workPhotos: [
          {
            id: "wp_1",
            imageKey: `sellers/${USER_1_FOLDER}/gallery/${SAMPLE_UUID}.webp`,
            caption: "Gift basket",
            isHidden: true,
          },
          {
            id: "wp_2",
            imageKey: `sellers/${USER_1_FOLDER}/gallery/22222222-2222-2222-2222-222222222222.webp`,
            caption: "Packaging table",
            isHidden: false,
          },
        ],
      });
      const dto = toPublicStorefrontDto(recordWithHiddenPhoto, 5);
      expect(dto?.workPhotos?.map((w) => w.id)).toEqual(["wp_2"]);

      const deactivatedDto = toPublicStorefrontDto(makePublicRecord({ isActive: false }), 5);
      expect(deactivatedDto).toBeNull();
    });

    it("supports USER-targeted storefront moderation and status-only updates without unnecessary cache revalidation", async () => {
      const revalidateStore = vi.fn();
      const userTargetHandler = createAdminReportItemHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        getReportById: async () => ({
          id: "rep_u1",
          targetType: "USER",
          targetId: "usr_seller",
          status: "OPEN",
        }),
        getStorefrontById: vi.fn(),
        getUserWithStorefrontById: async () => ({
          id: "usr_seller",
          storefront: { id: "sf_1", slug: "meera-rasoi", isActive: false },
        }),
        getWorkPhotoById: vi.fn(),
        applyModeration: async () => ({
          report: { id: "rep_u1", status: "OPEN" },
          moderatedWorkPhoto: null,
          moderatedStorefront: { id: "sf_1", slug: "meera-rasoi", isActive: true },
        }),
        revalidateStore,
      });

      const restoreRes = await userTargetHandler.PATCH(
        new Request("http://localhost/api/v1/admin/reports/rep_u1", {
          method: "PATCH",
          body: JSON.stringify({ storefrontActive: true }),
        }),
        "rep_u1"
      );
      expect(restoreRes.status).toBe(200);
      expect(revalidateStore).toHaveBeenCalledTimes(1);
      expect(revalidateStore).toHaveBeenCalledWith("meera-rasoi");

      const statusRevalidate = vi.fn();
      const statusOnlyRes = await createAdminReportItemHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        getReportById: async () => ({
          id: "rep_u2",
          targetType: "USER",
          targetId: "usr_no_shop",
          status: "OPEN",
        }),
        getStorefrontById: vi.fn(),
        getUserWithStorefrontById: vi.fn(),
        getWorkPhotoById: vi.fn(),
        applyModeration: async () => ({
          report: { id: "rep_u2", status: "RESOLVED" },
          moderatedWorkPhoto: null,
          moderatedStorefront: null,
        }),
        revalidateStore: statusRevalidate,
      }).PATCH(
        new Request("http://localhost/api/v1/admin/reports/rep_u2", {
          method: "PATCH",
          body: JSON.stringify({ status: "RESOLVED" }),
        }),
        "rep_u2"
      );
      expect(statusOnlyRes.status).toBe(200);
      expect(statusOnlyRes.headers.get("Cache-Control")).toBe("private, no-store");
      expect(statusRevalidate).not.toHaveBeenCalled();

      const errRes = await createAdminReportItemHandler({
        getAuthUser: adminAuth,
        isAdmin: () => true,
        getReportById: async () => {
          throw new Error("DB failure");
        },
        getStorefrontById: vi.fn(),
        getUserWithStorefrontById: vi.fn(),
        getWorkPhotoById: vi.fn(),
        applyModeration: vi.fn(),
        revalidateStore: statusRevalidate,
      }).PATCH(
        new Request("http://localhost/api/v1/admin/reports/rep_u2", {
          method: "PATCH",
          body: JSON.stringify({ status: "RESOLVED" }),
        }),
        "rep_u2"
      );
      expect(errRes.status).toBe(503);
      expect(errRes.headers.get("Cache-Control")).toBe("private, no-store");
    });
  });

  describe("4. Static wiring, cache invalidation (D3-07), client fetch & legal/footer audits", () => {
    it("uses revalidateTag(..., { expire: 0 }) + revalidatePath and never updateTag in moderation route.ts", () => {
      const routeSrc = readWorkspaceFile("src/app/api/v1/admin/reports/[id]/route.ts");
      expect(routeSrc).toContain("revalidateTag(`store-${slug}`, { expire: 0 })");
      expect(routeSrc).toContain("revalidatePath(`/store/${slug}`)");
      expect(routeSrc).not.toContain("updateTag");
      expect(routeSrc).toContain("isAdminClerkId");

      const listRouteSrc = readWorkspaceFile("src/app/api/v1/admin/reports/route.ts");
      expect(listRouteSrc).toContain("isAdminClerkId");
    });

    it("keeps /store/[slug]/page.tsx auth-free while adding FSSAI footer & StoreReportButton", () => {
      const storeSrc = readWorkspaceFile("src/app/store/[slug]/page.tsx");
      expect(storeSrc).not.toContain("auth(");
      expect(storeSrc).not.toContain("cookies(");
      expect(storeSrc).not.toContain("headers(");
      expect(storeSrc).not.toContain("connection(");
      expect(storeSrc).toContain("StoreReportButton");
      expect(storeSrc).toContain("does not hold or refund payments");
      expect(storeSrc).toContain("FSSAI");
      expect(storeSrc).toContain('href="/terms"');
      expect(storeSrc).toContain('href="/privacy"');
    });

    it("ensures StoreReportButton & AdminReportsClient avoid Clerk client hooks and raw .json() calls", () => {
      for (const filePath of [
        "src/components/StoreReportButton.tsx",
        "src/components/AdminReportsClient.tsx",
      ]) {
        const src = readWorkspaceFile(filePath);
        expect(src).toContain('"use client"');
        expect(src).toContain("safeParseJson");
        expect(src).not.toContain("@clerk/nextjs");
        expect(src).not.toMatch(/\.\s*json\s*\(/);
      }
      const adminClientSrc = readWorkspaceFile("src/components/AdminReportsClient.tsx");
      expect(adminClientSrc).toContain("getPublicMediaUrl");
      expect(adminClientSrc).toContain("Preview unavailable offline");
    });

    it("verifies /terms and /privacy include dark-mode-safe background and M3 legal disclosures", () => {
      const termsSrc = readWorkspaceFile("src/app/terms/page.tsx");
      expect(termsSrc).toContain("bg-[#FFFBF7]");
      expect(termsSrc).toContain("No Platform Payment Holding");
      expect(termsSrc).toContain("FSSAI");
      expect(termsSrc).toContain("intermediary");
      expect(termsSrc).toContain("grievance@udyamsaheli.in");
      expect(termsSrc).toContain('href="/privacy"');

      const privacySrc = readWorkspaceFile("src/app/privacy/page.tsx");
      expect(privacySrc).toContain("bg-[#FFFBF7]");
      expect(privacySrc).toContain("Buyer Phone Consent");
      expect(privacySrc).toContain("Seller Address Privacy");
      expect(privacySrc).toContain("work gallery");
      expect(privacySrc).toContain("EXIF/GPS");
      expect(privacySrc).toContain("Safety Reports");
      expect(privacySrc).toContain('href="/terms"');
    });
  });
});
