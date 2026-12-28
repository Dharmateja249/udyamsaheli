import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  createWorkPhotosHandler,
  WorkPhotoCapReachedError,
} from "@/app/api/v1/work-photos/handler";
import { createWorkPhotoItemHandler } from "@/app/api/v1/work-photos/[id]/handler";
import { AccountDeactivatedError } from "@/lib/http";
import {
  MAX_WORK_PHOTOS_PER_SELLER,
  getOpaqueSellerFolder,
  processUploadedImage,
} from "@/lib/media";
import {
  toPublicStorefrontDto,
  type StorefrontRecordForPublicDto,
} from "@/lib/public-storefront";

const ROOT = process.cwd();
const USER_1_FOLDER = getOpaqueSellerFolder("user_1");
const USER_2_FOLDER = getOpaqueSellerFolder("user_2");
const SAMPLE_UUID = "11111111-1111-1111-1111-111111111111";
const VALID_GALLERY_KEY = `sellers/${USER_1_FOLDER}/gallery/${SAMPLE_UUID}.webp`;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function collectAllKeys(obj: unknown): string[] {
  if (obj === null || typeof obj !== "object") return [];
  if (Array.isArray(obj)) {
    return obj.flatMap((item) => collectAllKeys(item));
  }
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    keys.push(k);
    keys.push(...collectAllKeys(v));
  }
  return keys;
}

const activeAuth = async () => ({
  clerkUserId: "clk_1",
  name: "Meera",
  verifiedPhone: "+919876543210",
});

const activeStorefront = {
  id: "sf_1",
  userId: "user_1",
  slug: "meera-rasoi",
  isActive: true,
};

function makeBasePublicRecord(): StorefrontRecordForPublicDto {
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
    paymentPolicy: "ADVANCE_PERCENT",
    advancePercent: 30,
    upiId: "meera@okaxis",
    fssaiNumber: "12345678901234",
    coverImageKey: `sellers/${USER_1_FOLDER}/cover/${SAMPLE_UUID}.jpg`,
    description: "Homemade pickles",
    isActive: true,
    products: [
      {
        id: "p_1",
        title: "Mango Pickle",
        description: "Sun-cured",
        pricePaise: 28000,
        unit: "500g",
        imageKey: `sellers/${USER_1_FOLDER}/product/${SAMPLE_UUID}.webp`,
        inStock: true,
        isMadeToOrder: false,
        deletedAt: null,
      },
    ],
  };
}

describe("Slice 1b: Work Gallery APIs, Guardrails & Public Storefront DTO", () => {
  describe("1. GET /api/v1/work-photos auth, storefront guards & Cache-Control", () => {
    it("returns 401 when unauthenticated", async () => {
      const handler = createWorkPhotosHandler({
        getAuthUser: async () => null,
        getSellerStorefront: vi.fn(),
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });

      const res = await handler.GET();
      expect(res.status).toBe(401);
    });

    it("returns 400 when seller has no storefront yet", async () => {
      const handler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => null,
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });

      const res = await handler.GET();
      expect(res.status).toBe(400);
    });

    it("returns 403 when storefront is inactive or user is soft-deleted", async () => {
      const inactiveHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => ({ ...activeStorefront, isActive: false }),
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect((await inactiveHandler.GET()).status).toBe(403);

      const deletedUserHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => ({
          ...activeStorefront,
          user: { deletedAt: new Date("2026-12-01T00:00:00Z") },
        }),
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect((await deletedUserHandler.GET()).status).toBe(403);

      const deactivatedErrHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => {
          throw new AccountDeactivatedError();
        },
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect((await deactivatedErrHandler.GET()).status).toBe(403);
    });

    it("returns 200 { workPhotos } with Cache-Control: private, no-store", async () => {
      const samplePhotos = [
        {
          id: "wp_1",
          imageKey: VALID_GALLERY_KEY,
          caption: "Festive hamper",
          isHidden: false,
          createdAt: "2026-12-10T10:00:00.000Z",
        },
      ];
      const listWorkPhotos = vi.fn().mockResolvedValue(samplePhotos);
      const handler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos,
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });

      const res = await handler.GET();
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(listWorkPhotos).toHaveBeenCalledWith("sf_1");
      expect(await res.json()).toEqual({ workPhotos: samplePhotos });
    });
  });

  describe("2. POST /api/v1/work-photos auth, storefront & JSON guards", () => {
    it("returns 401, 400 (no shop), 403 (inactive/deactivated), and 400 (bad JSON)", async () => {
      const unauthHandler = createWorkPhotosHandler({
        getAuthUser: async () => null,
        getSellerStorefront: vi.fn(),
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await unauthHandler.POST(
            new Request("http://localhost/api/v1/work-photos", {
              method: "POST",
              body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
            })
          )
        ).status
      ).toBe(401);

      const noStoreHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => null,
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await noStoreHandler.POST(
            new Request("http://localhost/api/v1/work-photos", {
              method: "POST",
              body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
            })
          )
        ).status
      ).toBe(400);

      const inactiveHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => ({ ...activeStorefront, isActive: false }),
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await inactiveHandler.POST(
            new Request("http://localhost/api/v1/work-photos", {
              method: "POST",
              body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
            })
          )
        ).status
      ).toBe(403);

      const deactivatedHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => {
          throw new AccountDeactivatedError();
        },
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await deactivatedHandler.POST(
            new Request("http://localhost/api/v1/work-photos", {
              method: "POST",
              body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
            })
          )
        ).status
      ).toBe(403);

      const badJsonHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: vi.fn(),
      });
      const badJsonRes = await badJsonHandler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{not-valid-json",
        })
      );
      expect(badJsonRes.status).toBe(400);
    });
  });

  describe("3. purpose='gallery' partition enforcement (D2-12) & WebP EXIF stripping", () => {
    it("accepts valid gallery key and rejects product, cover, cross-seller, traversal, query/fragment, svg, and wrong extension keys", async () => {
      const storageObjectExists = vi.fn().mockResolvedValue(true);
      const revalidateStore = vi.fn();
      const insertWorkPhoto = vi.fn().mockImplementation(async (input) => ({
        id: "wp_new",
        ...input,
        isHidden: false,
      }));

      const handler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos: vi.fn(),
        storageObjectExists,
        countWorkPhotos: async () => 0,
        insertWorkPhoto,
        revalidateStore,
      });

      const okRes = await handler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ imageKey: VALID_GALLERY_KEY, caption: "Handloom shawl" }),
        })
      );
      expect(okRes.status).toBe(201);
      expect(storageObjectExists).toHaveBeenCalledTimes(1);
      expect(revalidateStore).toHaveBeenCalledWith("meera-rasoi");

      storageObjectExists.mockClear();
      revalidateStore.mockClear();

      const badKeys = [
        `sellers/${USER_1_FOLDER}/product/${SAMPLE_UUID}.webp`,
        `sellers/${USER_1_FOLDER}/cover/${SAMPLE_UUID}.jpg`,
        `sellers/${USER_2_FOLDER}/gallery/${SAMPLE_UUID}.webp`,
        `sellers/${USER_1_FOLDER}/../${USER_2_FOLDER}/gallery/${SAMPLE_UUID}.webp`,
        `sellers/${USER_1_FOLDER}/%2e%2e/gallery/${SAMPLE_UUID}.webp`,
        `${VALID_GALLERY_KEY}?download=1`,
        `${VALID_GALLERY_KEY}#frag`,
        `sellers/${USER_1_FOLDER}/gallery/${SAMPLE_UUID}.svg`,
        `sellers/${USER_1_FOLDER}/gallery/${SAMPLE_UUID}.jpg`,
      ];

      for (const badKey of badKeys) {
        const res = await handler.POST(
          new Request("http://localhost/api/v1/work-photos", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ imageKey: badKey }),
          })
        );
        expect(res.status, `Expected 400 for key: ${badKey}`).toBe(400);
      }

      expect(storageObjectExists).not.toHaveBeenCalled();
      expect(revalidateStore).not.toHaveBeenCalled();
    });

    it("processes gallery uploads to WebP and strips EXIF GPS metadata", async () => {
      const jpegWithExif = await sharp({
        create: { width: 80, height: 60, channels: 3, background: { r: 210, g: 100, b: 40 } },
      })
        .jpeg()
        .withMetadata({ exif: { IFD0: { Make: "GPSCameraPhone" } } })
        .toBuffer();

      const out = await processUploadedImage(jpegWithExif, "gallery");
      expect(out.contentType).toBe("image/webp");
      expect(out.ext).toBe("webp");

      const meta = await sharp(out.buffer).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.exif).toBeUndefined();
    });
  });

  describe("4. stripInvisibleUnicode captions & Zod length bounds (D4-04)", () => {
    it("strips invisible Unicode from captions, defaults omitted captions, and enforces 200/260 bounds", async () => {
      const insertWorkPhoto = vi.fn().mockImplementation(async (input) => ({
        id: "wp_1",
        ...input,
        isHidden: false,
      }));
      const handler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos: vi.fn(),
        storageObjectExists: async () => true,
        countWorkPhotos: async () => 0,
        insertWorkPhoto,
        revalidateStore: vi.fn(),
      });

      // Omitted caption defaults to ""
      const resDefault = await handler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
        })
      );
      expect(resDefault.status).toBe(201);
      expect(insertWorkPhoto).toHaveBeenLastCalledWith({
        storefrontId: "sf_1",
        imageKey: VALID_GALLERY_KEY,
        caption: "",
      });

      // Strips zero-width and Bidi override chars
      const resBidi = await handler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            imageKey: `\u200B  ${VALID_GALLERY_KEY}\uFEFF `,
            caption: "\u200B  \u202EDiwali Hamper\uFEFF  ",
          }),
        })
      );
      expect(resBidi.status).toBe(201);
      expect(insertWorkPhoto).toHaveBeenLastCalledWith({
        storefrontId: "sf_1",
        imageKey: VALID_GALLERY_KEY,
        caption: "Diwali Hamper",
      });

      // Invisible-only caption -> ""
      const resInvisibleOnly = await handler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            imageKey: VALID_GALLERY_KEY,
            caption: "\u200B\u200C   ",
          }),
        })
      );
      expect(resInvisibleOnly.status).toBe(201);
      expect(insertWorkPhoto).toHaveBeenLastCalledWith({
        storefrontId: "sf_1",
        imageKey: VALID_GALLERY_KEY,
        caption: "",
      });

      // Exactly 200 visible chars (+ invisible padding) succeeds
      const exact200 = `${"a".repeat(200)}\u200B`;
      const res200 = await handler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ imageKey: VALID_GALLERY_KEY, caption: exact200 }),
        })
      );
      expect(res200.status).toBe(201);
      expect(insertWorkPhoto.mock.calls.at(-1)?.[0].caption).toHaveLength(200);

      // 201 visible chars fails
      const res201 = await handler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ imageKey: VALID_GALLERY_KEY, caption: "a".repeat(201) }),
        })
      );
      expect(res201.status).toBe(400);

      // Invalid imageKey length / emptiness
      for (const badPayload of [
        {},
        { imageKey: "" },
        { imageKey: "   " },
        { imageKey: "\u200B\uFEFF" },
        { imageKey: "a".repeat(261) },
      ]) {
        const resBad = await handler.POST(
          new Request("http://localhost/api/v1/work-photos", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(badPayload),
          })
        );
        expect(resBad.status).toBe(400);
      }
    });
  });

  describe("5. storageObjectExists check", () => {
    it("returns 400 and skips DB insert + revalidation when object does not exist in storage", async () => {
      const insertWorkPhoto = vi.fn();
      const createWorkPhotoWithCapCheck = vi.fn();
      const revalidateStore = vi.fn();

      const handler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos: vi.fn(),
        storageObjectExists: async () => false,
        countWorkPhotos: async () => 0,
        insertWorkPhoto,
        createWorkPhotoWithCapCheck,
        revalidateStore,
      });

      const res = await handler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
        })
      );
      expect(res.status).toBe(400);
      expect(insertWorkPhoto).not.toHaveBeenCalled();
      expect(createWorkPhotoWithCapCheck).not.toHaveBeenCalled();
      expect(revalidateStore).not.toHaveBeenCalled();
    });
  });

  describe("6. Transactional FOR UPDATE + MAX_WORK_PHOTOS_PER_SELLER = 20 cap (D1-05)", () => {
    it("allows the 20th photo (19 -> 20) and rejects the 21st (20 -> 21)", async () => {
      const revalidateStore = vi.fn();
      const insertWorkPhoto = vi.fn().mockResolvedValue({
        id: "wp_20",
        imageKey: VALID_GALLERY_KEY,
        caption: "",
      });

      const handlerAt19 = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos: vi.fn(),
        storageObjectExists: async () => true,
        countWorkPhotos: async () => MAX_WORK_PHOTOS_PER_SELLER - 1,
        insertWorkPhoto,
        revalidateStore,
      });

      const res20 = await handlerAt19.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
        })
      );
      expect(res20.status).toBe(201);
      expect(revalidateStore).toHaveBeenCalledWith("meera-rasoi");

      const revalidateAt20 = vi.fn();
      const insertAt20 = vi.fn();
      const handlerAt20 = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos: vi.fn(),
        storageObjectExists: async () => true,
        countWorkPhotos: async () => MAX_WORK_PHOTOS_PER_SELLER,
        insertWorkPhoto: insertAt20,
        revalidateStore: revalidateAt20,
      });

      const res21 = await handlerAt20.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
        })
      );
      expect(res21.status).toBe(400);
      expect(insertAt20).not.toHaveBeenCalled();
      expect(revalidateAt20).not.toHaveBeenCalled();
    });

    it("serializes 5 concurrent POSTs at count 19 via createWorkPhotoWithCapCheck (1x 201, 4x 400, hidden rows counted)", async () => {
      const storedPhotos = Array.from({ length: MAX_WORK_PHOTOS_PER_SELLER - 1 }, (_, i) => ({
        id: `wp_${i}`,
        isHidden: i === 0, // includes hidden photo to verify cap cannot be bypassed
      }));
      let txMutex = Promise.resolve();
      const revalidateStore = vi.fn();

      const handler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos: vi.fn(),
        storageObjectExists: async () => true,
        createWorkPhotoWithCapCheck: async (input) => {
          let release!: () => void;
          const prev = txMutex;
          txMutex = new Promise<void>((resolve) => {
            release = resolve;
          });
          await prev;
          try {
            await new Promise((r) => setTimeout(r, 5));
            if (storedPhotos.length >= MAX_WORK_PHOTOS_PER_SELLER) {
              throw new WorkPhotoCapReachedError();
            }
            const created = {
              id: `wp_${storedPhotos.length}`,
              imageKey: input.imageKey,
              caption: input.caption,
              isHidden: false,
            };
            storedPhotos.push({ id: created.id, isHidden: false });
            return created;
          } finally {
            release();
          }
        },
        revalidateStore,
      });

      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          handler.POST(
            new Request("http://localhost/api/v1/work-photos", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                imageKey: VALID_GALLERY_KEY,
                caption: `Concurrent ${idx}`,
              }),
            })
          )
        )
      );

      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      expect(responses.filter((r) => r.status === 400)).toHaveLength(4);
      expect(storedPhotos).toHaveLength(MAX_WORK_PHOTOS_PER_SELLER);
      expect(revalidateStore).toHaveBeenCalledTimes(1);
    });

    it("static audit: work-photos/route.ts uses $transaction + FOR UPDATE + full storefront count", () => {
      const src = readWorkspaceFile("src/app/api/v1/work-photos/route.ts");
      expect(src).toContain("prisma.$transaction");
      expect(src).toContain('SELECT id FROM "storefronts"');
      expect(src).toContain("FOR UPDATE");
      expect(src).toContain("MAX_WORK_PHOTOS_PER_SELLER");
      expect(src).toContain("tx.workPhoto.count");
      expect(src).not.toContain("isHidden: false");
    });
  });

  describe("7. DELETE /api/v1/work-photos/[id] auth, ownership & 404", () => {
    const samplePhoto = {
      id: "wp_1",
      imageKey: VALID_GALLERY_KEY,
      storefront: {
        id: "sf_1",
        userId: "user_1",
        slug: "meera-rasoi",
        isActive: true,
        user: { clerkUserId: "clk_1", deletedAt: null },
      },
    };

    it("enforces 401 unauth, 404 missing/P2025, 403 non-owner/inactive/deleted, and 200 owner delete", async () => {
      const unauthItem = createWorkPhotoItemHandler({
        getAuthUser: async () => null,
        getWorkPhotoWithStore: vi.fn(),
        deleteWorkPhoto: vi.fn(),
        removeFromStorage: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await unauthItem.DELETE(
            new Request("http://localhost/api/v1/work-photos/wp_1", { method: "DELETE" }),
            "wp_1"
          )
        ).status
      ).toBe(401);

      const missingItem = createWorkPhotoItemHandler({
        getAuthUser: activeAuth,
        getWorkPhotoWithStore: async () => null,
        deleteWorkPhoto: vi.fn(),
        removeFromStorage: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await missingItem.DELETE(
            new Request("http://localhost/api/v1/work-photos/wp_missing", { method: "DELETE" }),
            "wp_missing"
          )
        ).status
      ).toBe(404);

      const p2025Item = createWorkPhotoItemHandler({
        getAuthUser: activeAuth,
        getWorkPhotoWithStore: async () => samplePhoto,
        deleteWorkPhoto: async () => {
          throw Object.assign(new Error("Record to delete does not exist."), { code: "P2025" });
        },
        removeFromStorage: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await p2025Item.DELETE(
            new Request("http://localhost/api/v1/work-photos/wp_1", { method: "DELETE" }),
            "wp_1"
          )
        ).status
      ).toBe(404);

      const nonOwnerItem = createWorkPhotoItemHandler({
        getAuthUser: async () => ({
          clerkUserId: "clk_other",
          name: "Other",
          verifiedPhone: "+919800000000",
        }),
        getWorkPhotoWithStore: async () => samplePhoto,
        deleteWorkPhoto: vi.fn(),
        removeFromStorage: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await nonOwnerItem.DELETE(
            new Request("http://localhost/api/v1/work-photos/wp_1", { method: "DELETE" }),
            "wp_1"
          )
        ).status
      ).toBe(403);

      const inactiveShopItem = createWorkPhotoItemHandler({
        getAuthUser: activeAuth,
        getWorkPhotoWithStore: async () => ({
          ...samplePhoto,
          storefront: { ...samplePhoto.storefront, isActive: false },
        }),
        deleteWorkPhoto: vi.fn(),
        removeFromStorage: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await inactiveShopItem.DELETE(
            new Request("http://localhost/api/v1/work-photos/wp_1", { method: "DELETE" }),
            "wp_1"
          )
        ).status
      ).toBe(403);

      const deletedUserItem = createWorkPhotoItemHandler({
        getAuthUser: activeAuth,
        getWorkPhotoWithStore: async () => ({
          ...samplePhoto,
          storefront: {
            ...samplePhoto.storefront,
            user: { clerkUserId: "clk_1", deletedAt: new Date("2026-12-01T00:00:00Z") },
          },
        }),
        deleteWorkPhoto: vi.fn(),
        removeFromStorage: vi.fn(),
        revalidateStore: vi.fn(),
      });
      expect(
        (
          await deletedUserItem.DELETE(
            new Request("http://localhost/api/v1/work-photos/wp_1", { method: "DELETE" }),
            "wp_1"
          )
        ).status
      ).toBe(403);

      const deleteWorkPhoto = vi.fn().mockResolvedValue(undefined);
      const removeFromStorage = vi.fn().mockResolvedValue(undefined);
      const revalidateStore = vi.fn();
      const ownerItem = createWorkPhotoItemHandler({
        getAuthUser: activeAuth,
        getWorkPhotoWithStore: async () => samplePhoto,
        deleteWorkPhoto,
        isImageKeyReferenced: async () => false,
        removeFromStorage,
        revalidateStore,
      });
      const okRes = await ownerItem.DELETE(
        new Request("http://localhost/api/v1/work-photos/wp_1", { method: "DELETE" }),
        "wp_1"
      );
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ ok: true });
      expect(deleteWorkPhoto).toHaveBeenCalledWith("wp_1");
      expect(removeFromStorage).toHaveBeenCalledWith(VALID_GALLERY_KEY);
      expect(revalidateStore).toHaveBeenCalledWith("meera-rasoi");
    });
  });

  describe("8. Cross-table isImageKeyReferenced(imageKey, id) before removeFromStorage (D1-06)", () => {
    it("skips storage removal when key is referenced by active product, another workPhoto, or storefront coverImageKey", async () => {
      async function runDeleteScenario(opts: {
        products: Array<{ imageKey: string | null; deletedAt: Date | null }>;
        otherWorkPhotos: Array<{ id: string; imageKey: string }>;
        storefrontCoverKey: string | null;
      }) {
        const storage = new Set([VALID_GALLERY_KEY]);
        let workPhotos = [
          { id: "wp_target", imageKey: VALID_GALLERY_KEY },
          ...opts.otherWorkPhotos,
        ];

        const handler = createWorkPhotoItemHandler({
          getAuthUser: activeAuth,
          getWorkPhotoWithStore: async (id) => {
            const found = workPhotos.find((w) => w.id === id);
            if (!found) return null;
            return {
              id: found.id,
              imageKey: found.imageKey,
              storefront: {
                id: "sf_1",
                userId: "user_1",
                slug: "meera-rasoi",
                isActive: true,
                user: { clerkUserId: "clk_1", deletedAt: null },
              },
            };
          },
          deleteWorkPhoto: async (id) => {
            workPhotos = workPhotos.filter((w) => w.id !== id);
          },
          isImageKeyReferenced: async (key, excludeId) => {
            const inProd = opts.products.some(
              (p) => p.imageKey === key && p.deletedAt === null
            );
            const inWork = workPhotos.some(
              (w) => w.imageKey === key && w.id !== excludeId
            );
            const inCover = opts.storefrontCoverKey === key;
            return inProd || inWork || inCover;
          },
          removeFromStorage: async (key) => {
            storage.delete(key);
          },
          revalidateStore: vi.fn(),
        });

        const res = await handler.DELETE(
          new Request("http://localhost/api/v1/work-photos/wp_target", { method: "DELETE" }),
          "wp_target"
        );
        expect(res.status).toBe(200);
        expect(workPhotos.some((w) => w.id === "wp_target")).toBe(false);
        return storage.has(VALID_GALLERY_KEY);
      }

      // (a) Active product references key -> retained
      expect(
        await runDeleteScenario({
          products: [{ imageKey: VALID_GALLERY_KEY, deletedAt: null }],
          otherWorkPhotos: [],
          storefrontCoverKey: null,
        })
      ).toBe(true);

      // (b) Only soft-deleted product references key -> removed
      expect(
        await runDeleteScenario({
          products: [{ imageKey: VALID_GALLERY_KEY, deletedAt: new Date() }],
          otherWorkPhotos: [],
          storefrontCoverKey: null,
        })
      ).toBe(false);

      // (c) Another workPhoto references key -> retained
      expect(
        await runDeleteScenario({
          products: [],
          otherWorkPhotos: [{ id: "wp_other", imageKey: VALID_GALLERY_KEY }],
          storefrontCoverKey: null,
        })
      ).toBe(true);

      // (d) Storefront coverImageKey references key -> retained
      expect(
        await runDeleteScenario({
          products: [],
          otherWorkPhotos: [],
          storefrontCoverKey: VALID_GALLERY_KEY,
        })
      ).toBe(true);

      // (e) Unreferenced key -> removed
      expect(
        await runDeleteScenario({
          products: [],
          otherWorkPhotos: [],
          storefrontCoverKey: null,
        })
      ).toBe(false);
    });

    it("static audit: [id]/route.ts queries product (deletedAt: null), workPhoto (id != id), and storefront.coverImageKey", () => {
      const src = readWorkspaceFile("src/app/api/v1/work-photos/[id]/route.ts");
      expect(src).toContain("prisma.product.count");
      expect(src).toContain("deletedAt: null");
      expect(src).toContain("prisma.workPhoto.count");
      expect(src).toContain("id: { not: excludeWorkPhotoId }");
      expect(src).toContain("prisma.storefront.count");
      expect(src).toContain("coverImageKey");
    });
  });

  describe("9. revalidateStore(slug) & Next.js 16.5.1 cache contract (D3-07)", () => {
    it("static audit: route files use revalidateTag(..., { expire: 0 }) + revalidatePath and NEVER updateTag", () => {
      for (const rel of [
        "src/app/api/v1/work-photos/route.ts",
        "src/app/api/v1/work-photos/[id]/route.ts",
      ]) {
        const src = readWorkspaceFile(rel);
        expect(src).toContain("revalidateTag");
        expect(src).toContain("revalidatePath");
        expect(src).toContain("{ expire: 0 }");
        expect(src).not.toContain("updateTag");
      }
    });
  });

  describe("10. toPublicStorefrontDto workPhotos, Slice 1a compatibility & RSC/UI invariants", () => {
    it("omits workPhotos when undefined (Slice 1a compatibility)", () => {
      const dto = toPublicStorefrontDto(makeBasePublicRecord(), 2);
      expect(dto).not.toBeNull();
      expect("workPhotos" in dto!).toBe(false);
      expect(dto!.workPhotos).toBeUndefined();
    });

    it("filters out isHidden: true photos, strips isHidden key, and passes recursive forbidden-key scan", () => {
      const record: StorefrontRecordForPublicDto = {
        ...makeBasePublicRecord(),
        workPhotos: [
          {
            id: "wp_visible",
            imageKey: VALID_GALLERY_KEY,
            caption: "Silk Dupatta",
            isHidden: false,
          },
          {
            id: "wp_hidden",
            imageKey: `sellers/${USER_1_FOLDER}/gallery/22222222-2222-2222-2222-222222222222.webp`,
            caption: "Moderation hidden",
            isHidden: true,
          },
        ],
      };

      const dto = toPublicStorefrontDto(record, 3);
      expect(dto).not.toBeNull();
      expect(dto!.workPhotos).toEqual([
        {
          id: "wp_visible",
          imageKey: VALID_GALLERY_KEY,
          caption: "Silk Dupatta",
        },
      ]);

      const keys = collectAllKeys(dto);
      for (const forbidden of [
        "isHidden",
        "whatsappNumber",
        "pendingWhatsappNumber",
        "whatsappCodeHash",
        "upiId",
        "loginPhone",
        "fullAddress",
        "landmark",
        "userId",
      ]) {
        expect(keys).not.toContain(forbidden);
      }
    });

    it("static audit: public-storefront.ts & store/seller pages preserve auth-free cache & UI guardrails", () => {
      const stripComments = (code: string) =>
        code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

      const publicStore = [ "public-storefront.ts", "storefront-query.ts", "public-storefront.dev.ts" ]
        .map(file => readWorkspaceFile("src/lib/" + file)).join("\n");
      expect(publicStore).toContain('"use cache"');
      expect(publicStore).toContain("isHidden: false");
      expect(publicStore).toContain('COUNT(DISTINCT "customerId")::int');
      expect(publicStore).toContain('"customerId" <> ${storefront.userId}');
      expect(stripComments(publicStore)).not.toMatch(/\b(auth|cookies|headers)\s*\(/);

      const storePage = readWorkspaceFile("src/app/store/[slug]/page.tsx");
      expect(storePage).toContain("Work Gallery");
      expect(stripComments(storePage)).not.toMatch(/\b(auth|cookies|headers)\s*\(/);

      const sellerGalleryPage = readWorkspaceFile("src/app/seller/gallery/page.tsx");
      expect(sellerGalleryPage).toContain("SellerGalleryClient");
      expect(stripComments(sellerGalleryPage)).not.toMatch(
        /\b(auth|cookies|headers|connection)\s*\(/
      );

      const galleryClient = readWorkspaceFile("src/components/SellerGalleryClient.tsx");
      expect(galleryClient).toContain("Avoid house numbers, nameplates, or street signs");
      expect(galleryClient).toContain('compressImageForUpload(file, "gallery")');
      expect(galleryClient).toContain('fd.append("purpose", "gallery")');
      expect(galleryClient).toContain("safeParseJson");
      expect(galleryClient).not.toContain("@/lib/media");
    });
  });

  describe("11. Structured error handling (D3-01)", () => {
    it("returns 503 JSON via toStructuredErrorResponse on unexpected DB/storage throws and succeeds on DELETE when storage cleanup fails", async () => {
      const revalidateOnErr = vi.fn();

      const getFailHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => {
          throw new Error("DB connection timeout");
        },
        listWorkPhotos: vi.fn(),
        storageObjectExists: vi.fn(),
        insertWorkPhoto: vi.fn(),
        revalidateStore: revalidateOnErr,
      });
      const getFailRes = await getFailHandler.GET();
      expect(getFailRes.status).toBe(503);
      expect(await getFailRes.json()).toHaveProperty("error");

      const postFailHandler = createWorkPhotosHandler({
        getAuthUser: activeAuth,
        getSellerStorefront: async () => activeStorefront,
        listWorkPhotos: vi.fn(),
        storageObjectExists: async () => {
          throw new Error("Storage HEAD timeout");
        },
        insertWorkPhoto: vi.fn(),
        revalidateStore: revalidateOnErr,
      });
      const postFailRes = await postFailHandler.POST(
        new Request("http://localhost/api/v1/work-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ imageKey: VALID_GALLERY_KEY }),
        })
      );
      expect(postFailRes.status).toBe(503);
      expect(revalidateOnErr).not.toHaveBeenCalled();

      const delFailHandler = createWorkPhotoItemHandler({
        getAuthUser: activeAuth,
        getWorkPhotoWithStore: async () => {
          throw new Error("DB read failure");
        },
        deleteWorkPhoto: vi.fn(),
        removeFromStorage: vi.fn(),
        revalidateStore: revalidateOnErr,
      });
      const delFailRes = await delFailHandler.DELETE(
        new Request("http://localhost/api/v1/work-photos/wp_1", { method: "DELETE" }),
        "wp_1"
      );
      expect(delFailRes.status).toBe(503);
      expect(revalidateOnErr).not.toHaveBeenCalled();

      // Best-effort storage removal rejection after DB delete still returns 200 { ok: true }
      const revalidateOnStorageErr = vi.fn();
      const delStorageFailHandler = createWorkPhotoItemHandler({
        getAuthUser: activeAuth,
        getWorkPhotoWithStore: async () => ({
          id: "wp_1",
          imageKey: VALID_GALLERY_KEY,
          storefront: {
            id: "sf_1",
            userId: "user_1",
            slug: "meera-rasoi",
            isActive: true,
            user: { clerkUserId: "clk_1", deletedAt: null },
          },
        }),
        deleteWorkPhoto: async () => undefined,
        isImageKeyReferenced: async () => false,
        removeFromStorage: async () => {
          throw new Error("Supabase transient 502");
        },
        revalidateStore: revalidateOnStorageErr,
      });
      const delStorageFailRes = await delStorageFailHandler.DELETE(
        new Request("http://localhost/api/v1/work-photos/wp_1", { method: "DELETE" }),
        "wp_1"
      );
      expect(delStorageFailRes.status).toBe(200);
      expect(await delStorageFailRes.json()).toEqual({ ok: true });
      expect(revalidateOnStorageErr).toHaveBeenCalledWith("meera-rasoi");
    });
  });
});
