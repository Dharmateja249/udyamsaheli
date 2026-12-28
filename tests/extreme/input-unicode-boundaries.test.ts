import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  ORDER_CAPS,
  buildUpiUri,
  buildWhatsAppUrl,
  calculateOrderSplit,
  computePayloadHash,
  generateSlug,
  normalizeIndianPhone,
} from "@/lib/domain";
import {
  MAX_UPLOAD_BYTES,
  detectImageMimeFromMagicBytes,
  getOpaqueSellerFolder,
  processUploadedImage,
} from "@/lib/media";
import {
  createProductHandler,
  createProductItemHandler,
} from "@/app/api/v1/products/handler";
import { createStorefrontMeHandler } from "@/app/api/v1/storefronts/me/handler";
import { createUploadImageHandler } from "@/app/api/v1/uploads/image/handler";

describe("Dimension 4: Input, Unicode & Boundary Extremes", () => {
  it("enforces Indian mobile numbers (+91[6-9]XXXXXXXXX) and rejects landlines, toll-free, 5-series & non-IN", () => {
    expect(normalizeIndianPhone(" +91 98765-43210 ")).toBe("+919876543210");
    expect(normalizeIndianPhone("09876543210")).toBe("+919876543210");

    expect(() => normalizeIndianPhone("01123456789")).toThrow();
    expect(() => normalizeIndianPhone("1800112233")).toThrow();
    expect(() => normalizeIndianPhone("5123456789")).toThrow();
    expect(() => normalizeIndianPhone("+14155552671")).toThrow();
    expect(() => normalizeIndianPhone("+9198765")).toThrow();
    expect(() => normalizeIndianPhone("12345")).toThrow();
    expect(() => normalizeIndianPhone("")).toThrow();
  });

  it("tests generateSlug on Hindi, mixed Hindi+ASCII, emoji, zero-width, RTL, reserved slugs & 48-char trim", () => {
    expect(generateSlug("मीरा की रसोई", "abc123")).toBe("shop-abc123");
    expect(generateSlug("लक्ष्मी A1", "abc123")).toBe("a1");
    expect(generateSlug("🍪🧁✨", "e1e2e3")).toBe("shop-e1e2e3");
    expect(generateSlug("\u200B\u200C\uFEFF", "zw0001")).toBe("shop-zw0001");
    expect(generateSlug("\u202Eabc", "rtl001")).toBe("abc");
    expect(generateSlug("admin")).toBe("admin-shop");

    const slug48 = generateSlug(`${"a".repeat(47)} b`);
    expect(slug48.length).toBeLessThanOrEqual(48);
    expect(slug48.endsWith("-")).toBe(false);
    expect(slug48).toBe("a".repeat(47));
  });

  it("rejects invisible zero-width and Bidi override strings in storefront and product Zod schemas", async () => {
    const sfHandler = createStorefrontMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: async () => ({ id: "u_1" }),
      getStorefrontByUserId: async () => null,
      saveStorefront: vi.fn(),
      revalidateStore: vi.fn(),
    });

    const sfRes = await sfHandler(
      new Request("http://localhost/api/v1/storefronts/me", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "\u200B\u200B",
          category: "OTHER",
          locationVisibility: "HOME_BASED",
          locality: "\u200B\u200C",
          pincode: "302017",
          fullAddress: "\u200B\u200B\u200B\u200B\u200B",
        }),
      })
    );
    expect(sfRes.status).toBe(400);

    const prodHandler = createProductHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      getSellerStorefront: async () => ({ id: "sf_1", userId: "u_1", slug: "s", isActive: true }),
      countActiveProducts: async () => 0,
      storageObjectExists: async () => true,
      insertProduct: vi.fn(),
      revalidateStore: vi.fn(),
    });

    const prodRes = await prodHandler(
      new Request("http://localhost/api/v1/products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "\u202E\u200B",
          pricePaise: 100,
        }),
      })
    );
    expect(prodRes.status).toBe(400);
  });

  it("enforces MAX_ORDER_TOTAL_PAISE = 2B cap and >=100 paise UPI guard against INT4 overflow", () => {
    const onePaiseSplit = calculateOrderSplit(1, "ADVANCE_PERCENT", 50);
    expect(onePaiseSplit).toEqual({ upfrontPaise: 0, remainingPaise: 1 });
    expect(() =>
      buildUpiUri({
        upiId: "meera@okaxis",
        payeeName: "Meera",
        amountPaise: onePaiseSplit.upfrontPaise,
        orderNumber: 1,
      })
    ).toThrow(/at least ₹1\.00/);

    const largeSafe = calculateOrderSplit(10_000_001, "ADVANCE_PERCENT", 33);
    expect(largeSafe.upfrontPaise + largeSafe.remainingPaise).toBe(10_000_001);

    expect(() =>
      calculateOrderSplit(ORDER_CAPS.MAX_ORDER_TOTAL_PAISE + 1, "ADVANCE_PERCENT", 30)
    ).toThrow(/maximum allowed limit/);
  });

  it("rejects duplicate productId entries in computePayloadHash", () => {
    expect(() =>
      computePayloadHash({
        storefrontId: "sf_1",
        items: [
          { productId: "prod_1", quantity: 2 },
          { productId: "prod_1", quantity: 3 },
        ],
      })
    ).toThrow(/Duplicate productId/);
  });

  it("encodes spaces as %20 in buildUpiUri and rejects noisy non-phone text in buildWhatsAppUrl", () => {
    const upi = buildUpiUri({
      upiId: "meera@okaxis",
      payeeName: "Meera Rasoi",
      amountPaise: 15000,
      orderNumber: 7,
    });
    expect(upi).toContain("pn=Meera%20Rasoi");
    expect(upi).toContain("tn=Order%20%230007");
    expect(upi).toContain("am=150.00");

    expect(() =>
      buildWhatsAppUrl({
        phoneE164: "abc9876543210def",
        text: "Hi & Bye",
      })
    ).toThrow();

    expect(
      buildWhatsAppUrl({
        phoneE164: "+919876543210",
        text: "Hi & Bye",
      })
    ).toBe("https://wa.me/919876543210?text=Hi%20%26%20Bye");
  });

  it("stress-tests processUploadedImage & createUploadImageHandler: EXIF strip, magic-byte, polyglot, corrupt, 0B, >5MB, >25MP", async () => {
    // 1. Valid JPEG/PNG/WebP & EXIF GPS stripping
    const jpegWithExif = await sharp({
      create: { width: 80, height: 60, channels: 3, background: { r: 255, g: 100, b: 20 } },
    })
      .jpeg()
      .withMetadata({
        exif: {
          IFD0: { Make: "FakePhoneWithGPS" },
          IFD2: { UserComment: "lat=26.85,lon=75.81" },
        },
      })
      .toBuffer();

    const preMeta = await sharp(jpegWithExif).metadata();
    expect(preMeta.exif).toBeDefined();

    const processedCover = await processUploadedImage(jpegWithExif, "cover");
    expect(processedCover.contentType).toBe("image/jpeg");
    const coverMeta = await sharp(processedCover.buffer).metadata();
    expect(coverMeta.exif).toBeUndefined();

    const webpBuf = await sharp({
      create: { width: 40, height: 40, channels: 3, background: { r: 20, g: 180, b: 90 } },
    })
      .webp()
      .toBuffer();
    const processedProduct = await processUploadedImage(webpBuf, "product");
    expect(processedProduct.contentType).toBe("image/webp");

    // 2. Polyglot JPEG + trailing HTML payload: Sharp re-encoding strips trailing HTML script
    const polyglot = Buffer.concat([
      jpegWithExif,
      Buffer.from("\n<html><script>alert('xss')</script></html>"),
    ]);
    expect(detectImageMimeFromMagicBytes(polyglot)).toBe("image/jpeg");
    const sanitizedPolyglot = await processUploadedImage(polyglot, "product");
    expect(sanitizedPolyglot.buffer.toString("utf8")).not.toContain("<script>");

    // 3. Magic-byte mismatch: HTML/SVG renamed as .jpg
    const fakeJpg = Buffer.from("<svg onload=alert(1)></svg>");
    await expect(processUploadedImage(fakeJpg, "product")).rejects.toThrow(
      /Unsupported image format/
    );

    // 4. Truncated / corrupt JPEG (valid FF D8 FF header, corrupt body)
    const corruptJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xde, 0xad]);
    await expect(processUploadedImage(corruptJpeg, "product")).rejects.toThrow();

    // 5. 0-byte & > 5MB
    await expect(processUploadedImage(Buffer.alloc(0), "product")).rejects.toThrow(/1 byte and 5 MB/);
    await expect(
      processUploadedImage(Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0xff), "product")
    ).rejects.toThrow(/1 byte and 5 MB/);

    // 6. > 25MP decompression bomb (5001x5001 solid PNG is ~47KB compressed, < 5MB, > 25_000_000 pixels)
    const bombPng = await sharp({
      create: { width: 5001, height: 5001, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bombPng.length).toBeLessThan(MAX_UPLOAD_BYTES);
    await expect(processUploadedImage(bombPng, "product")).rejects.toThrow(/pixel limit/i);

    // 7. Handler level rejects disguised HTML & 0-byte & >5MB cleanly with 400
    const handler = createUploadImageHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: vi.fn(),
      uploadToStorage: vi.fn(),
    });

    const badForm = new FormData();
    badForm.append("purpose", "product");
    badForm.append("file", new File([fakeJpg], "evil.jpg", { type: "image/jpeg" }));
    const badRes = await handler(
      new Request("http://localhost/api/v1/uploads/image", {
        method: "POST",
        body: badForm,
      })
    );
    expect(badRes.status).toBe(400);

    const emptyForm = new FormData();
    emptyForm.append("purpose", "product");
    emptyForm.append("file", new File([new Uint8Array(0)], "empty.jpg", { type: "image/jpeg" }));
    const emptyRes = await handler(
      new Request("http://localhost/api/v1/uploads/image", {
        method: "POST",
        body: emptyForm,
      })
    );
    expect(emptyRes.status).toBe(400);
  });

  it("preserves omitted fields on partial PUT /api/v1/products/[id] instead of wiping them with defaults", async () => {
    const updateProduct = vi.fn().mockResolvedValue({ id: "prod_1" });
    const existingKey = `sellers/${getOpaqueSellerFolder("u_1")}/product/11111111-1111-1111-1111-111111111111.webp`;
    const itemHandler = createProductItemHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      getProductWithStore: async () => ({
        id: "prod_1",
        imageKey: existingKey,
        deletedAt: null,
        storefront: {
          id: "sf_1",
          userId: "u_1",
          slug: "meera",
          isActive: true,
          user: { clerkUserId: "clk_1" },
        },
      }),
      storageObjectExists: async () => true,
      updateProduct,
      softDeleteProduct: vi.fn(),
      removeFromStorage: vi.fn().mockResolvedValue(undefined),
      revalidateStore: vi.fn(),
    });

    const res = await itemHandler.PUT(
      new Request("http://localhost/api/v1/products/prod_1", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Updated Price Only",
          pricePaise: 32000,
        }),
      }),
      "prod_1"
    );

    expect(res.status).toBe(200);
    expect(updateProduct).toHaveBeenCalledWith("prod_1", {
      title: "Updated Price Only",
      pricePaise: 32000,
    });
  });

  it("demonstrates Slice 2a WhatsApp 1600-char body overflow with 25 max-length product titles + notes", () => {
    const TWILIO_WHATSAPP_MAX_BODY = 1600;
    const longItems = Array.from({ length: ORDER_CAPS.MAX_LINE_ITEMS_PER_ORDER }, (_, i) => ({
      title: `Handcrafted Organic Spice Mix Batch ${String(i + 1).padStart(2, "0")} `.padEnd(100, "x"),
      qty: 50,
    }));
    const notes = "Please pack separately. ".repeat(20); // ~480 chars

    const rawBody = [
      "New Order #0099 from Priya (+919876543210)",
      ...longItems.map((it) => `- ${it.title} x${it.qty}`),
      `Notes: ${notes}`,
      "Manage: https://udyamsaheli.in/seller/orders/ord_123",
    ].join("\n");

    expect(rawBody.length).toBeGreaterThan(TWILIO_WHATSAPP_MAX_BODY);
  });
});
