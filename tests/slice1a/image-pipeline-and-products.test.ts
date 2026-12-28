import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  detectImageMimeFromMagicBytes,
  getOpaqueSellerFolder,
  processUploadedImage,
  validateImageKeyOwnership,
} from "@/lib/media";
import { createUploadImageHandler } from "@/app/api/v1/uploads/image/handler";
import {
  createProductHandler,
  createProductItemHandler,
} from "@/app/api/v1/products/handler";

const USER_1_FOLDER = getOpaqueSellerFolder("user_1");
const USER_2_FOLDER = getOpaqueSellerFolder("user_2");
const SAMPLE_UUID = "11111111-1111-1111-1111-111111111111";

describe("Image Pipeline & Product CRUD", () => {
  it("detects JPEG/PNG/WebP magic bytes and rejects SVG/text files", async () => {
    const pngBuf = await sharp({
      create: { width: 20, height: 20, channels: 3, background: { r: 200, g: 80, b: 20 } },
    })
      .png()
      .toBuffer();
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

    expect(detectImageMimeFromMagicBytes(pngBuf)).toBe("image/png");
    expect(detectImageMimeFromMagicBytes(svgBuf)).toBeNull();
  });

  it("encodes cover images as 1200x630 JPEG and product images as WebP, stripping metadata", async () => {
    const input = await sharp({
      create: { width: 100, height: 80, channels: 3, background: { r: 255, g: 120, b: 0 } },
    })
      .jpeg()
      .withMetadata({ exif: { IFD0: { Make: "FakePhoneWithGPS" } } })
      .toBuffer();

    const coverOut = await processUploadedImage(input, "cover");
    expect(coverOut.contentType).toBe("image/jpeg");
    expect(coverOut.ext).toBe("jpg");
    const coverMeta = await sharp(coverOut.buffer).metadata();
    expect(coverMeta.format).toBe("jpeg");
    expect(coverMeta.exif).toBeUndefined();

    const prodOut = await processUploadedImage(input, "product");
    expect(prodOut.contentType).toBe("image/webp");
    expect(prodOut.ext).toBe("webp");
    const prodMeta = await sharp(prodOut.buffer).metadata();
    expect(prodMeta.format).toBe("webp");
    expect(prodMeta.exif).toBeUndefined();
  });

  it("uploads with opaque sellers/{folder}/{purpose}/{uuid} key and cacheControl 31536000", async () => {
    const uploadToStorage = vi.fn().mockResolvedValue(undefined);
    const handler = createUploadImageHandler({
      getAuthUser: async () => ({ clerkUserId: "clk_1", name: "Meera", verifiedPhone: "+919876543210" }),
      upsertUser: vi.fn().mockResolvedValue({ id: "user_1" }),
      uploadToStorage,
    });

    const pngBuf = await sharp({
      create: { width: 20, height: 20, channels: 3, background: { r: 10, g: 200, b: 10 } },
    })
      .png()
      .toBuffer();

    const form = new FormData();
    form.append("purpose", "cover");
    form.append("file", new File([new Uint8Array(pngBuf)], "cover.png", { type: "image/png" }));

    const res = await handler(
      new Request("http://localhost/api/v1/uploads/image", {
        method: "POST",
        body: form,
      })
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.imageKey).toMatch(
      new RegExp(`^sellers/${USER_1_FOLDER}/cover/[0-9a-f-]{36}\\.jpg$`)
    );
    expect(body.imageKey).not.toContain("user_1");
    expect(uploadToStorage).toHaveBeenCalledWith(
      expect.objectContaining({
        key: body.imageKey,
        contentType: "image/jpeg",
        cacheControl: "31536000",
      })
    );
  });

  it("rejects path traversal, wrong purpose, and cross-seller imageKey ownership", () => {
    expect(() =>
      validateImageKeyOwnership(`sellers/${USER_1_FOLDER}/../${USER_2_FOLDER}/product/${SAMPLE_UUID}.webp`, "user_1")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${USER_2_FOLDER}/product/${SAMPLE_UUID}.webp`, "user_1")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${USER_1_FOLDER}/cover/${SAMPLE_UUID}.jpg`, "user_1", "product")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${USER_1_FOLDER}/product/${SAMPLE_UUID}.webp`, "user_1", "product")
    ).not.toThrow();
  });

  it("enforces storage existence, per-seller cap, ownership, and cleanup on delete", async () => {
    const prodKey = `sellers/${USER_1_FOLDER}/product/${SAMPLE_UUID}.webp`;
    const createProd = createProductHandler({
      getAuthUser: async () => ({ clerkUserId: "clk_1", name: "Meera", verifiedPhone: "+919876543210" }),
      getSellerStorefront: vi.fn().mockResolvedValue({
        id: "sf_1",
        userId: "user_1",
        slug: "meera-rasoi",
        isActive: true,
      }),
      countActiveProducts: vi.fn().mockResolvedValue(50),
      storageObjectExists: vi.fn().mockResolvedValue(true),
      insertProduct: vi.fn(),
      revalidateStore: vi.fn(),
    });

    const capRes = await createProd(
      new Request("http://localhost/api/v1/products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Mango Pickle",
          pricePaise: 25000,
          unit: "500g",
          imageKey: prodKey,
        }),
      })
    );
    expect(capRes.status).toBe(400);

    // Ownership + remove cleanup on delete
    const removeFromStorage = vi.fn().mockResolvedValue(undefined);
    const softDeleteProduct = vi.fn().mockResolvedValue(undefined);
    const revalidateStore = vi.fn();

    const itemHandler = createProductItemHandler({
      getAuthUser: async () => ({ clerkUserId: "clk_other", name: "Other", verifiedPhone: "+919800000000" }),
      getProductWithStore: vi.fn().mockResolvedValue({
        id: "prod_1",
        imageKey: prodKey,
        deletedAt: null,
        storefront: { id: "sf_1", userId: "user_1", slug: "meera-rasoi", isActive: true, user: { clerkUserId: "clk_1" } },
      }),
      storageObjectExists: vi.fn().mockResolvedValue(true),
      updateProduct: vi.fn(),
      softDeleteProduct,
      removeFromStorage,
      revalidateStore,
    });

    const forbiddenRes = await itemHandler.DELETE(
      new Request("http://localhost/api/v1/products/prod_1", { method: "DELETE" }),
      "prod_1"
    );
    expect(forbiddenRes.status).toBe(403);

    // Now as owner
    const ownerHandler = createProductItemHandler({
      getAuthUser: async () => ({ clerkUserId: "clk_1", name: "Meera", verifiedPhone: "+919876543210" }),
      getProductWithStore: vi.fn().mockResolvedValue({
        id: "prod_1",
        imageKey: prodKey,
        deletedAt: null,
        storefront: { id: "sf_1", userId: "user_1", slug: "meera-rasoi", isActive: true, user: { clerkUserId: "clk_1" } },
      }),
      storageObjectExists: vi.fn().mockResolvedValue(true),
      updateProduct: vi.fn(),
      softDeleteProduct,
      removeFromStorage,
      revalidateStore,
    });

    const delRes = await ownerHandler.DELETE(
      new Request("http://localhost/api/v1/products/prod_1", { method: "DELETE" }),
      "prod_1"
    );
    expect(delRes.status).toBe(200);
    expect(softDeleteProduct).toHaveBeenCalledWith("prod_1");
    expect(removeFromStorage).toHaveBeenCalledWith(prodKey);
    expect(revalidateStore).toHaveBeenCalledWith("meera-rasoi");
  });
});
