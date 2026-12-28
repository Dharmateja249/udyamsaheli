import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
  LocationVisibility,
  OrderStatus,
  PaymentPolicy,
} from "@prisma/client";
import { verifyConstantTimeSecret } from "@/lib/domain";
import {
  assertAuthBypassSafe,
  listPublicEnvLeakViolations,
} from "@/lib/guards";
import {
  getOpaqueSellerFolder,
  validateImageKeyOwnership,
} from "@/lib/media";
import { toPublicStorefrontDto } from "@/lib/public-storefront";
import { createMeHandler } from "@/app/api/v1/me/handler";
import { createProductHandler } from "@/app/api/v1/products/handler";
import { createStorefrontMeHandler } from "@/app/api/v1/storefronts/me/handler";

const rootDir = path.resolve(__dirname, "../..");
const SAMPLE_UUID = "11111111-1111-1111-1111-111111111111";

describe("Dimension 2: Security, Privacy & Multi-Tenancy Probes (Implemented Code)", () => {
  it("never exposes internal User.id inside opaque coverImageKey/product.imageKey and strips HOME_BASED address", () => {
    const internalUserId = "cm4secretUserId987";
    const opaqueFolder = getOpaqueSellerFolder(internalUserId);
    const dto = toPublicStorefrontDto(
      {
        id: "sf_1",
        slug: "meera-rasoi",
        name: "Meera Rasoi",
        category: "FOOD_SPICES",
        locationVisibility: "HOME_BASED",
        locality: "Malviya Nagar",
        landmark: "Opposite Water Tank",
        pincode: "302017",
        fullAddress: "House 14, Lane 3",
        acceptingOrders: true,
        acceptsBulkOrders: false,
        bulkOrderNote: null,
        paymentPolicy: "ADVANCE_PERCENT",
        advancePercent: 30,
        upiId: "meera@okaxis",
        fssaiNumber: null,
        coverImageKey: `sellers/${opaqueFolder}/cover/${SAMPLE_UUID}.jpg`,
        description: "Homemade spices",
        isActive: true,
        products: [
          {
            id: "p_1",
            title: "Haldi Powder",
            description: "Fresh",
            pricePaise: 12000,
            unit: "200g",
            imageKey: `sellers/${opaqueFolder}/product/${SAMPLE_UUID}.webp`,
            inStock: true,
            isMadeToOrder: false,
            deletedAt: null,
          },
        ],
      },
      2
    );

    expect(dto).not.toBeNull();
    expect(dto!.landmark).toBeUndefined();
    expect(dto!.fullAddress).toBeUndefined();
    expect(JSON.stringify(dto)).not.toContain("meera@okaxis");
    expect(JSON.stringify(dto)).not.toContain("House 14");
    expect(dto!.coverImageKey).not.toContain(internalUserId);
    expect(dto!.products[0].imageKey).not.toContain(internalUserId);
  });

  it("verifies GET /api/v1/me route uses explicit select excluding whatsappCodeHash, and sets no-store", async () => {
    const meRouteSrc = fs.readFileSync(
      path.join(rootDir, "src/app/api/v1/me/route.ts"),
      "utf8"
    );
    expect(meRouteSrc).toContain("prisma.storefront.findUnique");
    expect(meRouteSrc).toContain("select:");
    expect(meRouteSrc).not.toContain("whatsappCodeHash");
    expect(meRouteSrc).not.toContain("whatsappCodeExpiresAt");

    const handler = createMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUserAndLoadStorefront: async () => ({
        user: { id: "u_1", name: "Meera", loginPhone: "+919876543210" },
        storefront: {
          id: "sf_1",
          pendingWhatsappNumber: "+919999999999",
        },
      }),
    });

    const res = await handler();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = (await res.json()) as { storefront: Record<string, unknown> };
    expect(body.storefront.whatsappCodeHash).toBeUndefined();
  });

  it("blocks inactive (isActive=false) / soft-deleted sellers from mutating storefront or products (403)", async () => {
    const storefrontsRouteSrc = fs.readFileSync(
      path.join(rootDir, "src/app/api/v1/storefronts/me/route.ts"),
      "utf8"
    );
    const productsRouteSrc = fs.readFileSync(
      path.join(rootDir, "src/app/api/v1/products/route.ts"),
      "utf8"
    );
    const authSrc = fs.readFileSync(
      path.join(rootDir, "src/lib/auth.ts"),
      "utf8"
    );

    expect(storefrontsRouteSrc).toContain("isActive: true");
    expect(productsRouteSrc).toContain("isActive: true");
    expect(productsRouteSrc).toContain("deletedAt: null");
    expect(authSrc).toContain("AccountDeactivatedError");

    const sfHandler = createStorefrontMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_suspended",
        name: "Suspended",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: async () => ({ id: "u_suspended" }),
      getStorefrontByUserId: async () => ({
        id: "sf_inactive",
        slug: "deactivated-shop",
        isActive: false,
        whatsappVerifiedAt: null,
      }),
      saveStorefront: vi.fn(),
      revalidateStore: vi.fn(),
    });

    const sfRes = await sfHandler(
      new Request("http://localhost/api/v1/storefronts/me", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Reactivated Name",
          category: "OTHER",
          locationVisibility: "HOME_BASED",
          locality: "Jaipur",
          pincode: "302017",
          fullAddress: "House 1, Road 2",
          paymentPolicy: "FULL_ON_PICKUP",
        }),
      })
    );
    expect(sfRes.status).toBe(403);

    const prodHandler = createProductHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_suspended",
        name: "Suspended",
        verifiedPhone: "+919876543210",
      }),
      getSellerStorefront: async () => ({
        id: "sf_inactive",
        userId: "u_suspended",
        slug: "deactivated-shop",
        isActive: false,
      }),
      countActiveProducts: async () => 0,
      storageObjectExists: async () => true,
      insertProduct: vi.fn(),
      revalidateStore: vi.fn(),
    });

    const prodRes = await prodHandler(
      new Request("http://localhost/api/v1/products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Blocked Seller Item", pricePaise: 5000 }),
      })
    );
    expect(prodRes.status).toBe(403);
  });

  it("rejects validateImageKeyOwnership bypasses (%2e%2e, query params, fragments, .svg, wrong purpose)", () => {
    const folder = getOpaqueSellerFolder("user_1");
    expect(() =>
      validateImageKeyOwnership(`sellers/${folder}/../user_2/product/${SAMPLE_UUID}.webp`, "user_1")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${folder}/product/${SAMPLE_UUID}.webp\\x`, "user_1")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${folder}/%2e%2e/user_2/product/${SAMPLE_UUID}.webp`, "user_1")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${folder}/product/${SAMPLE_UUID}.webp?query=1`, "user_1")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${folder}/product/${SAMPLE_UUID}.webp#frag`, "user_1")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${folder}/product/${SAMPLE_UUID}.svg`, "user_1")
    ).toThrow();
    expect(() =>
      validateImageKeyOwnership(`sellers/${folder}/product/${SAMPLE_UUID}.webp`, "user_1", "product")
    ).not.toThrow();
  });

  it("tests verifyConstantTimeSecret fixed-length, mismatch, variable-length & rejects empty secrets", () => {
    const digestA = createHmac("sha256", "k").update("123456").digest("hex");
    const digestB = createHmac("sha256", "k").update("123457").digest("hex");

    expect(verifyConstantTimeSecret(digestA, digestA)).toBe(true);
    expect(verifyConstantTimeSecret(digestA, digestB)).toBe(false);
    expect(verifyConstantTimeSecret("short", "much-longer-secret")).toBe(false);
    expect(verifyConstantTimeSecret("", "")).toBe(false);
  });

  it("enforces assertAuthBypassSafe blocks staging/preview/production and allows only NODE_ENV=test", () => {
    expect(() =>
      assertAuthBypassSafe({
        NODE_ENV: "production",
        ALLOW_TEST_AUTH_BYPASS: "true",
      })
    ).toThrow(/NODE_ENV=test/i);

    expect(() =>
      assertAuthBypassSafe({
        NODE_ENV: "staging",
        ALLOW_TEST_AUTH_BYPASS: "true",
      })
    ).toThrow(/NODE_ENV=test/i);

    expect(() =>
      assertAuthBypassSafe({
        NODE_ENV: "test",
        ALLOW_TEST_AUTH_BYPASS: "true",
      })
    ).not.toThrow();

    expect(
      listPublicEnvLeakViolations({
        NEXT_PUBLIC_STORAGE_PUBLIC_BASE_URL: "https://example.supabase.co/storage/v1/object/public",
        NEXT_PUBLIC_TWILIO_AUTH_TOKEN: "leak1",
        NEXT_PUBLIC_SWEEP_SECRET: "leak2",
        NEXT_PUBLIC_DATABASE_URL: "leak3",
      })
    ).toEqual([
      "NEXT_PUBLIC_TWILIO_AUTH_TOKEN",
      "NEXT_PUBLIC_SWEEP_SECRET",
      "NEXT_PUBLIC_DATABASE_URL",
    ]);
  });

  it("verifies src/proxy.ts bypasses manifest.json, .well-known, webhooks, and sweep endpoints", () => {
    const proxySrc = fs.readFileSync(path.join(rootDir, "src/proxy.ts"), "utf8");
    expect(proxySrc).toContain('"/api/v1/webhooks/(.*)"');
    expect(proxySrc).toContain('"/api/v1/internal/sweep"');
    expect(proxySrc).toContain('"/manifest.json"');
    expect(proxySrc).toContain('"/.well-known/(.*)"');
  });
});

describe("Dimension 2: Slice 1b/2a Blueprint Security & Privacy Contracts", () => {
  interface BlueprintOrderRecord {
    id: string;
    customerId: string;
    status: OrderStatus;
    paymentPolicySnapshot: PaymentPolicy;
    totalPaise: number;
    upfrontPaise: number;
    remainingPaise: number;
    customerName: string;
    customerPhone: string;
    cancelReason: string | null;
    refundNote: string | null;
    storefront: {
      userId: string;
      name: string;
      locationVisibility: LocationVisibility;
      locality: string;
      landmark: string;
      fullAddress: string;
      whatsappNumber: string;
      upiId: string | null;
    };
  }

  // Reference specification-compliant serializer for Slice 2a GET /api/v1/orders/[id]
  function projectOrderForRole(
    order: BlueprintOrderRecord,
    viewerUserId: string | null
  ) {
    if (!viewerUserId) return null;
    const isCustomer = order.customerId === viewerUserId;
    const isSeller = order.storefront.userId === viewerUserId;
    if (!isCustomer && !isSeller) return null;

    if (isSeller) {
      return {
        role: "SELLER" as const,
        id: order.id,
        status: order.status,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        cancelReason: order.cancelReason,
        refundNote: order.refundNote,
      };
    }

    const revealSellerContact =
      order.status === "ACCEPTED" ||
      order.status === "READY" ||
      order.status === "COMPLETED";

    const revealPrivateAddress =
      order.storefront.locationVisibility === "PUBLIC_SHOP" || revealSellerContact;

    const revealUpi =
      revealSellerContact &&
      order.paymentPolicySnapshot !== "FULL_ON_PICKUP" &&
      Boolean(order.storefront.upiId);

    return {
      role: "CUSTOMER" as const,
      id: order.id,
      status: order.status,
      locality: order.storefront.locality,
      landmark: revealPrivateAddress ? order.storefront.landmark : undefined,
      fullAddress: revealPrivateAddress ? order.storefront.fullAddress : undefined,
      whatsappNumber: revealSellerContact
        ? order.storefront.whatsappNumber
        : undefined,
      upiId: revealUpi ? order.storefront.upiId : undefined,
      cancelReason: order.status === "CANCELLED" ? order.cancelReason : undefined,
      refundNote: undefined,
    };
  }

  it("enforces full status x role x visibility x policy projection matrix including ACCEPTED -> CANCELLED re-hiding", () => {
    const statuses: OrderStatus[] = [
      "PENDING",
      "ACCEPTED",
      "READY",
      "COMPLETED",
      "CANCELLED",
    ];
    const viewers = [
      { label: "guest", id: null },
      { label: "otherCustomer", id: "u_other_cust" },
      { label: "customer", id: "u_cust" },
      { label: "otherSeller", id: "u_other_sell" },
      { label: "seller", id: "u_sell" },
    ] as const;
    const visibilities: LocationVisibility[] = ["HOME_BASED", "PUBLIC_SHOP"];
    const policies: PaymentPolicy[] = [
      "FULL_ON_PICKUP",
      "ADVANCE_PERCENT",
      "FULL_UPFRONT",
    ];

    for (const status of statuses) {
      for (const visibility of visibilities) {
        for (const policy of policies) {
          const order: BlueprintOrderRecord = {
            id: "ord_1",
            customerId: "u_cust",
            status,
            paymentPolicySnapshot: policy,
            totalPaise: 50000,
            upfrontPaise: policy === "FULL_ON_PICKUP" ? 0 : 25000,
            remainingPaise: policy === "FULL_ON_PICKUP" ? 50000 : 25000,
            customerName: "Priya",
            customerPhone: "+919811111111",
            cancelReason: status === "CANCELLED" ? "Out of ingredients" : null,
            refundNote: "Internal seller note",
            storefront: {
              userId: "u_sell",
              name: "Meera Rasoi",
              locationVisibility: visibility,
              locality: "Malviya Nagar",
              landmark: "Near Park",
              fullAddress: "House 42, Secret Lane",
              whatsappNumber: "+919822222222",
              upiId: policy === "FULL_ON_PICKUP" ? null : "meera@okaxis",
            },
          };

          for (const viewer of viewers) {
            const view = projectOrderForRole(order, viewer.id);

            if (
              viewer.label === "guest" ||
              viewer.label === "otherCustomer" ||
              viewer.label === "otherSeller"
            ) {
              expect(view).toBeNull();
              continue;
            }

            if (viewer.label === "seller") {
              expect(view?.role).toBe("SELLER");
              if (view?.role === "SELLER") {
                expect(view.customerPhone).toBe("+919811111111");
                expect(view.refundNote).toBe("Internal seller note");
              }
              continue;
            }

            // viewer.label === "customer"
            expect(view?.role).toBe("CUSTOMER");
            if (view?.role !== "CUSTOMER") continue;

            const isRevealed =
              status === "ACCEPTED" || status === "READY" || status === "COMPLETED";

            if (visibility === "HOME_BASED") {
              expect(view.fullAddress).toBe(
                isRevealed ? "House 42, Secret Lane" : undefined
              );
              expect(view.landmark).toBe(isRevealed ? "Near Park" : undefined);
            } else {
              expect(view.fullAddress).toBe("House 42, Secret Lane");
              expect(view.landmark).toBe("Near Park");
            }

            expect(view.whatsappNumber).toBe(
              isRevealed ? "+919822222222" : undefined
            );

            const shouldSeeUpi = isRevealed && policy !== "FULL_ON_PICKUP";
            expect(view.upiId).toBe(shouldSeeUpi ? "meera@okaxis" : undefined);
            expect(view.refundNote).toBeUndefined();
          }
        }
      }
    }

    // Explicit regression: ACCEPTED -> CANCELLED must re-hide HOME_BASED address, whatsappNumber, and upiId
    const cancelledAfterAccept = projectOrderForRole(
      {
        id: "ord_rehide",
        customerId: "u_cust",
        status: "CANCELLED",
        paymentPolicySnapshot: "FULL_UPFRONT",
        totalPaise: 50000,
        upfrontPaise: 50000,
        remainingPaise: 0,
        customerName: "Priya",
        customerPhone: "+919811111111",
        cancelReason: "Seller unavailable",
        refundNote: "Refunded via UPI",
        storefront: {
          userId: "u_sell",
          name: "Meera Rasoi",
          locationVisibility: "HOME_BASED",
          locality: "Malviya Nagar",
          landmark: "Near Park",
          fullAddress: "House 42, Secret Lane",
          whatsappNumber: "+919822222222",
          upiId: "meera@okaxis",
        },
      },
      "u_cust"
    );
    expect(cancelledAfterAccept?.role).toBe("CUSTOMER");
    if (cancelledAfterAccept?.role === "CUSTOMER") {
      expect(cancelledAfterAccept.fullAddress).toBeUndefined();
      expect(cancelledAfterAccept.landmark).toBeUndefined();
      expect(cancelledAfterAccept.whatsappNumber).toBeUndefined();
      expect(cancelledAfterAccept.upiId).toBeUndefined();
    }
  });

  it("verifies X-Twilio-Signature HMAC-SHA1 against PUBLIC_BASE_URL and fails closed when secret is absent", () => {
    function computeTwilioSignature(
      authToken: string,
      url: string,
      params: Record<string, string>
    ): string {
      const sortedKeys = Object.keys(params).sort();
      const data = sortedKeys.reduce((acc, k) => acc + k + params[k], url);
      return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
    }

    function verifyTwilioWebhook(opts: {
      authToken: string | undefined;
      publicBaseUrl: string | undefined;
      headerSignature: string | null;
      formParams: Record<string, string>;
    }): boolean {
      if (!opts.authToken || !opts.publicBaseUrl || !opts.headerSignature) {
        return false;
      }
      const callbackUrl = `${opts.publicBaseUrl.replace(/\/+$/, "")}/api/v1/webhooks/twilio-status`;
      const expected = computeTwilioSignature(
        opts.authToken,
        callbackUrl,
        opts.formParams
      );
      return verifyConstantTimeSecret(opts.headerSignature, expected);
    }

    const token = "twilio-auth-token-test";
    const publicUrl = "https://udyamsaheli.in";
    const params = {
      MessageSid: "SM123456",
      MessageStatus: "delivered",
      To: "whatsapp:+919822222222",
    };
    const validSig = computeTwilioSignature(
      token,
      `${publicUrl}/api/v1/webhooks/twilio-status`,
      params
    );

    expect(
      verifyTwilioWebhook({
        authToken: token,
        publicBaseUrl: publicUrl,
        headerSignature: validSig,
        formParams: params,
      })
    ).toBe(true);

    // Tampered status body rejected
    expect(
      verifyTwilioWebhook({
        authToken: token,
        publicBaseUrl: publicUrl,
        headerSignature: validSig,
        formParams: { ...params, MessageStatus: "failed" },
      })
    ).toBe(false);

    // Proxy host mismatch rejected (e.g. internal http://localhost:3000)
    expect(
      verifyTwilioWebhook({
        authToken: token,
        publicBaseUrl: "http://localhost:3000",
        headerSignature: validSig,
        formParams: params,
      })
    ).toBe(false);

    // Missing header or missing token fails closed
    expect(
      verifyTwilioWebhook({
        authToken: token,
        publicBaseUrl: publicUrl,
        headerSignature: null,
        formParams: params,
      })
    ).toBe(false);
    expect(
      verifyTwilioWebhook({
        authToken: undefined,
        publicBaseUrl: publicUrl,
        headerSignature: validSig,
        formParams: params,
      })
    ).toBe(false);
  });

  it("prevents ADMIN_CLERK_IDS substring spoofing (user_12 vs user_123) and empty-string bypass", () => {
    const rawEnv = "user_123, user_456";

    // Naive substring check is vulnerable
    expect(rawEnv.includes("user_12")).toBe(true);
    expect(rawEnv.includes("")).toBe(true);

    // Exact Set membership guard
    function isAdminClerkId(clerkUserId: string, adminIdsCsv: string | undefined): boolean {
      if (!clerkUserId || !adminIdsCsv) return false;
      const allowlist = new Set(
        adminIdsCsv
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean)
      );
      return allowlist.has(clerkUserId);
    }

    expect(isAdminClerkId("user_12", rawEnv)).toBe(false);
    expect(isAdminClerkId("", rawEnv)).toBe(false);
    expect(isAdminClerkId("", "")).toBe(false);
    expect(isAdminClerkId("user_123", rawEnv)).toBe(true);
    expect(isAdminClerkId("user_456", rawEnv)).toBe(true);
  });

  it("enforces blocked-customer error-ordering oracle consistency before stock/quota checks", () => {
    const GENERIC_DECLINE = "Seller is currently not accepting orders";

    function evaluateOrderPreconditions(input: {
      storeAcceptingOrders: boolean;
      isBlocked: boolean;
      hourlyOrderCount: number;
      requestedItemsInStock: boolean;
    }): { ok: boolean; error?: string } {
      // Blocked check MUST run alongside acceptingOrders BEFORE stock or hourly quota
      if (!input.storeAcceptingOrders || input.isBlocked) {
        return { ok: false, error: GENERIC_DECLINE };
      }
      if (input.hourlyOrderCount >= 10) {
        return { ok: false, error: "Hourly order limit reached" };
      }
      if (!input.requestedItemsInStock) {
        return { ok: false, error: "One or more items are out of stock" };
      }
      return { ok: true };
    }

    const pausedResponse = evaluateOrderPreconditions({
      storeAcceptingOrders: false,
      isBlocked: false,
      hourlyOrderCount: 0,
      requestedItemsInStock: true,
    });
    const blockedWithBadCartAndQuota = evaluateOrderPreconditions({
      storeAcceptingOrders: true,
      isBlocked: true,
      hourlyOrderCount: 99,
      requestedItemsInStock: false,
    });

    expect(blockedWithBadCartAndQuota).toEqual(pausedResponse);
    expect(blockedWithBadCartAndQuota.error).toBe(GENERIC_DECLINE);
  });
});
