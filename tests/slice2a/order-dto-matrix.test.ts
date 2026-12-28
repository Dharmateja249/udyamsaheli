import fs from "node:fs";
import path from "node:path";
import type {
  LocationVisibility,
  OrderStatus,
  PaymentPolicy,
} from "@prisma/client";
import { describe, expect, it } from "vitest";
import { NO_STORE_HEADERS } from "@/app/api/v1/orders/handler";
import { createOrderDetailHandler } from "@/app/api/v1/orders/[id]/handler";
import {
  ORDER_DTO_SELECT,
  toOrderDto,
  type CustomerOrderDto,
  type OrderDtoInput,
  type SellerOrderDto,
} from "@/lib/order-dto";

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function listDirectoriesRecursively(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const fullPath = path.join(dir, entry.name);
      results.push(fullPath, ...listDirectoriesRecursively(fullPath));
    }
  }
  return results;
}

function collectFlatMessages(
  node: unknown,
  prefix = ""
): Record<string, string> {
  if (typeof node === "string") {
    return { [prefix]: node };
  }
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    throw new Error(`Invalid translation value at "${prefix}"`);
  }
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    Object.assign(out, collectFlatMessages(val, nextPrefix));
  }
  return out;
}

function extractPlaceholders(template: string): string[] {
  const matches = template.matchAll(/\{([a-zA-Z0-9_]+)(?:,[^}]*)?\}/g);
  return Array.from(new Set(Array.from(matches, (m) => m[1]))).sort();
}

it("shares the delivery PIN before acceptance and protects both street addresses", () => {
  const order: OrderDtoInput = {
    ...makeOrderInput({ status: "PENDING", visibility: "PUBLIC_SHOP", policy: "FULL_ON_PICKUP" }),
    fulfillmentType: "DELIVERY", deliveryPincode: "500001", deliveryFeePaise: 1000,
    deliveryAddress: "12 Example Road",
  };
  expect(toOrderDto(order, "seller_1")).toMatchObject({ deliveryPincode: "500001", deliveryAddress: null });
  expect(toOrderDto({ ...order, status: "ACCEPTED" }, "seller_1")?.deliveryAddress).toBe(order.deliveryAddress);
  expect(toOrderDto({ ...order, status: "CANCELLED" }, "seller_1")?.deliveryAddress).toBeNull();
  expect(toOrderDto({ ...order, status: "ACCEPTED" }, "cust_1")?.storefront.fullAddress).toBeNull();
  expect(toOrderDto(order, "outsider")).toBeNull();
});

function makeOrderInput(params: {
  status: OrderStatus;
  visibility: LocationVisibility;
  policy: PaymentPolicy;
  upiId?: string | null;
  withNotifications?: boolean;
}): OrderDtoInput {
  const isAcceptedOrBeyond =
    params.status === "ACCEPTED" ||
    params.status === "READY" ||
    params.status === "COMPLETED";

  return {
    id: "ord_matrix_1",
    storefrontId: "sf_1",
    customerId: "cust_1",
    orderNumber: 7,
    orderType: "STANDARD",
    fulfillmentType: "PICKUP",
    customerName: "Asha Devi",
    customerPhone: "+919811112222",
    preferredPickupTime: "5 PM",
    notes: "Call on arrival",
    paymentPolicySnapshot: params.policy,
    advancePercentSnapshot: params.policy === "ADVANCE_PERCENT" ? 30 : null,
    totalPaise: 50000,
    upfrontPaise:
      params.policy === "FULL_ON_PICKUP"
        ? 0
        : params.policy === "FULL_UPFRONT"
          ? 50000
          : 15000,
    remainingPaise:
      params.policy === "FULL_ON_PICKUP"
        ? 50000
        : params.policy === "FULL_UPFRONT"
          ? 0
          : 35000,
    paymentStatus: "UNPAID",
    status: params.status,
    expiresAt: new Date("2026-06-02T10:00:00Z"),
    acceptedAt: isAcceptedOrBeyond ? new Date("2026-06-01T11:00:00Z") : null,
    readyAt:
      params.status === "READY" || params.status === "COMPLETED"
        ? new Date("2026-06-01T13:00:00Z")
        : null,
    completedAt:
      params.status === "COMPLETED" ? new Date("2026-06-01T15:00:00Z") : null,
    cancelledAt:
      params.status === "CANCELLED" ? new Date("2026-06-01T12:00:00Z") : null,
    cancelledBy: params.status === "CANCELLED" ? "SELLER" : null,
    cancelReason:
      params.status === "CANCELLED" ? "Out of ingredient" : "Old stale reason",
    refundNote: "Refunded ₹150 via GPay",
    createdAt: new Date("2026-06-01T10:00:00Z"),
    storefront: {
      id: "sf_1",
      userId: "seller_1",
      slug: "meera-rasoi",
      name: "Meera's Rasoi",
      category: "FOOD_SPICES",
      locationVisibility: params.visibility,
      locality: "Malviya Nagar",
      landmark: "Behind Central Park",
      fullAddress: "Flat 402, Shanti Residency",
      whatsappNumber: "+919876543210",
      upiId: params.upiId === undefined ? "meera@okaxis" : params.upiId,
    },
    items: [
      {
        id: "oi_1",
        productId: "prod_1",
        titleSnapshot: "Mango Pickle",
        unitPricePaise: 25000,
        quantity: 2,
      },
    ],
    notifications: params.withNotifications
      ? [
          {
            id: "notif_1",
            status: "FAILED",
            attempts: 2,
            lastError: "permanent_63016: Outside 24h window",
            notifiedAt: null,
            nextRetryAt: null,
            createdAt: new Date("2026-06-01T10:00:01Z"),
          },
        ]
      : undefined,
  };
}

describe("Slice 2a — Order DTO Privacy Matrix, Route Contract & UI/i18n Static Audits", () => {
  describe("1. toOrderDto strict status × viewer × visibility × policy matrix", () => {
    it("keeps checkout pickup and payment details stable without exposing them before acceptance", () => {
      const order = makeOrderInput({
        status: "ACCEPTED", visibility: "HOME_BASED", policy: "ADVANCE_PERCENT",
      });
      order.fullAddressSnapshot = "Original pickup";
      order.landmarkSnapshot = "Original landmark";
      order.whatsappNumberSnapshot = "+919876543210";
      order.upiIdSnapshot = "original@upi";
      expect(toOrderDto(order, "cust_1")?.storefront).toMatchObject({
        fullAddress: "Original pickup", landmark: "Original landmark",
        whatsappNumber: "+919876543210", upiId: "original@upi",
      });
      order.status = "CANCELLED";
      expect(toOrderDto(order, "cust_1")?.storefront).toMatchObject({
        fullAddress: null, landmark: null, whatsappNumber: null, upiId: null,
      });
    });

    const statuses: OrderStatus[] = [
      "PENDING",
      "QUOTED",
      "ACCEPTED",
      "READY",
      "COMPLETED",
      "CANCELLED",
    ];
    const visibilities: LocationVisibility[] = ["HOME_BASED", "PUBLIC_SHOP"];
    const policies: PaymentPolicy[] = [
      "FULL_ON_PICKUP",
      "ADVANCE_PERCENT",
      "FULL_UPFRONT",
    ];
    const nonParticipantViewers: Array<string | null> = [
      null,
      "other_customer",
      "other_seller",
    ];

    it("enforces full privacy matrix across 6 statuses × 5 viewers × 2 visibilities × 3 policies", () => {
      for (const status of statuses) {
        for (const visibility of visibilities) {
          for (const policy of policies) {
            const input = makeOrderInput({
              status,
              visibility,
              policy,
              withNotifications: true,
            });

            // 1. Non-participants & unauthenticated guests receive null
            for (const viewer of nonParticipantViewers) {
              expect(toOrderDto(input, viewer)).toBeNull();
            }

            // 2. Seller receives full SellerOrderDto
            const sellerDto = toOrderDto(
              input,
              "seller_1"
            ) as SellerOrderDto | null;
            expect(sellerDto).not.toBeNull();
            expect(sellerDto!.viewerRole).toBe("SELLER");
            expect(sellerDto!.formattedOrderNumber).toBe("#0007");
            expect(sellerDto!.customerId).toBe("cust_1");
            expect(sellerDto!.customerName).toBe("Asha Devi");
            expect(sellerDto!.customerPhone).toBe("+919811112222");
            expect(sellerDto!.refundNote).toBe("Refunded ₹150 via GPay");
            expect(sellerDto!.storefront.fullAddress).toBe(
              "Flat 402, Shanti Residency"
            );
            expect(sellerDto!.storefront.landmark).toBe("Behind Central Park");
            expect(sellerDto!.storefront.whatsappNumber).toBe("+919876543210");
            expect(sellerDto!.storefront.upiId).toBe("meera@okaxis");
            expect(sellerDto!.notifications).toHaveLength(1);
            expect(sellerDto!.notifications![0].lastError).toContain("63016");

            // 3. Customer receives strictly gated CustomerOrderDto
            const customerDto = toOrderDto(
              input,
              "cust_1"
            ) as CustomerOrderDto | null;
            expect(customerDto).not.toBeNull();
            expect(customerDto!.viewerRole).toBe("CUSTOMER");
            expect("refundNote" in customerDto!).toBe(false);
            expect("notifications" in customerDto!).toBe(false);
            expect(customerDto!.refundNote).toBeUndefined();
            expect(customerDto!.notifications).toBeUndefined();

            const isRevealed =
              status === "ACCEPTED" ||
              status === "READY" ||
              status === "COMPLETED";

            const expectAddress = visibility === "PUBLIC_SHOP" || isRevealed;
            expect(customerDto!.storefront.fullAddress).toBe(
              expectAddress ? "Flat 402, Shanti Residency" : null
            );
            expect(customerDto!.storefront.landmark).toBe(
              expectAddress ? "Behind Central Park" : null
            );
            expect(customerDto!.storefront.whatsappNumber).toBe(
              isRevealed ? "+919876543210" : null
            );

            const expectUpi = isRevealed && policy !== "FULL_ON_PICKUP";
            expect(customerDto!.storefront.upiId).toBe(
              expectUpi ? "meera@okaxis" : null
            );

            expect(customerDto!.cancelReason).toBe(
              status === "CANCELLED" ? "Out of ingredient" : null
            );
          }
        }
      }
    });

    it("re-hides private HOME_BASED address, whatsappNumber, and upiId when ACCEPTED -> CANCELLED (D2-09)", () => {
      const previouslyAcceptedThenCancelled: OrderDtoInput = {
        ...makeOrderInput({
          status: "CANCELLED",
          visibility: "HOME_BASED",
          policy: "FULL_UPFRONT",
          upiId: "meera@okaxis",
        }),
        acceptedAt: new Date("2026-06-01T11:00:00Z"),
        cancelledAt: new Date("2026-06-01T12:00:00Z"),
        cancelledBy: "SELLER",
        cancelReason: "Ingredient spoiled",
      };

      const dto = toOrderDto(
        previouslyAcceptedThenCancelled,
        "cust_1"
      ) as CustomerOrderDto;

      expect(dto.storefront.fullAddress).toBeNull();
      expect(dto.storefront.landmark).toBeNull();
      expect(dto.storefront.whatsappNumber).toBeNull();
      expect(dto.storefront.upiId).toBeNull();
      expect(dto.cancelReason).toBe("Ingredient spoiled");
      expect("refundNote" in dto).toBe(false);
    });

    it("normalizes whitespace-only upiId to null for customers and uses safe ORDER_DTO_SELECT", () => {
      const whitespaceUpi = makeOrderInput({
        status: "ACCEPTED",
        visibility: "HOME_BASED",
        policy: "FULL_UPFRONT",
        upiId: "   ",
      });
      const dto = toOrderDto(whitespaceUpi, "cust_1") as CustomerOrderDto;
      expect(dto.storefront.upiId).toBeNull();

      const serializedSelect = JSON.stringify(ORDER_DTO_SELECT);
      expect(serializedSelect).not.toContain("idempotencyKey");
      expect(serializedSelect).not.toContain("payloadHash");
      expect(serializedSelect).not.toContain("whatsappCodeHash");
    });
  });

  describe("2. GET /api/v1/orders/[id] handler contract", () => {
    it("enforces 401, 404 for non-participants, role-specific DTOs, and Cache-Control: private, no-store", async () => {
      const sample = makeOrderInput({
        status: "PENDING",
        visibility: "HOME_BASED",
        policy: "ADVANCE_PERCENT",
        withNotifications: true,
      });

      const makeDetailFor = (viewer: { clerkUserId: string; id: string } | null) =>
        createOrderDetailHandler({
          getAuthUser: async () =>
            viewer
              ? {
                  clerkUserId: viewer.clerkUserId,
                  name: "Viewer",
                  verifiedPhone: "+919811112222",
                }
              : null,
          upsertUser: async () => ({ id: viewer!.id }),
          findOrderById: async (id) => (id === sample.id ? sample : null),
        });

      const unauthRes = await makeDetailFor(null).GET(
        new Request("http://localhost/api/v1/orders/ord_matrix_1"),
        "ord_matrix_1"
      );
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("Cache-Control")).toBe(
        NO_STORE_HEADERS["Cache-Control"]
      );

      const strangerRes = await makeDetailFor({
        clerkUserId: "clk_other",
        id: "other_user",
      }).GET(
        new Request("http://localhost/api/v1/orders/ord_matrix_1"),
        "ord_matrix_1"
      );
      expect(strangerRes.status).toBe(404);
      expect(strangerRes.headers.get("Cache-Control")).toBe("private, no-store");

      const custRes = await makeDetailFor({
        clerkUserId: "clk_cust",
        id: "cust_1",
      }).GET(
        new Request("http://localhost/api/v1/orders/ord_matrix_1"),
        "ord_matrix_1"
      );
      expect(custRes.status).toBe(200);
      expect(custRes.headers.get("Cache-Control")).toBe("private, no-store");
      const custBody = await custRes.json();
      expect(custBody.order.viewerRole).toBe("CUSTOMER");
      expect(custBody.order.storefront.fullAddress).toBeNull();
      expect("refundNote" in custBody.order).toBe(false);

      const sellerRes = await makeDetailFor({
        clerkUserId: "clk_seller",
        id: "seller_1",
      }).GET(
        new Request("http://localhost/api/v1/orders/ord_matrix_1"),
        "ord_matrix_1"
      );
      expect(sellerRes.status).toBe(200);
      expect(sellerRes.headers.get("Cache-Control")).toBe("private, no-store");
      const sellerBody = await sellerRes.json();
      expect(sellerBody.order.viewerRole).toBe("SELLER");
      expect(sellerBody.order.refundNote).toBe("Refunded ₹150 via GPay");
    });
  });

  describe("3. Static UI, Next.js 16 cacheComponents, store/[slug] purity & i18n checks", () => {
    it("contains zero [locale] directories under src/app/ and zero force-dynamic in Slice 2a pages", () => {
      const appDirs = listDirectoriesRecursively(path.join(ROOT, "src/app"));
      expect(
        appDirs.filter((d) => path.basename(d).includes("[locale]"))
      ).toEqual([]);

      for (const pagePath of [
        "src/app/orders/page.tsx",
        "src/app/orders/[id]/page.tsx",
        "src/app/seller/orders/page.tsx",
        "src/app/seller/orders/[id]/page.tsx",
      ]) {
        const src = stripComments(readWorkspaceFile(pagePath));
        expect(src).toContain("<Suspense");
        expect(src).toContain("await connection()");
        expect(src).not.toContain("force-dynamic");
        if (pagePath.startsWith("src/app/orders")) {
          expect(src).not.toContain("next-intl");
        }
      }
    });

    it('keeps src/app/store/[slug]/page.tsx "use cache" pure with only the minimal client cart seam', () => {
      const storePage = stripComments(
        readWorkspaceFile("src/app/store/[slug]/page.tsx")
      );
      expect(storePage).toContain("getCachedPublicStorefront");
      expect(storePage).toContain("<Suspense");
      expect(storePage).toContain("CartProvider");
      expect(storePage).toContain("AddToCartButton");
      expect(storePage).toContain("StoreCartDrawer");
      expect(storePage).not.toMatch(
        /\b(auth|cookies|headers|connection|getLocale|getMessages|getTranslations)\s*\(/
      );
      expect(storePage).not.toContain("next/headers");
      expect(storePage).not.toContain("next-intl");
    });

    it("enforces safeParseJson, cart storage key, seller nav link, and browser alert controls across M3 client components", () => {
      for (const componentPath of [
        "src/components/cart/StoreCartDrawer.tsx",
        "src/components/orders/CustomerOrdersListClient.tsx",
        "src/components/orders/CustomerOrderClient.tsx",
        "src/components/seller/SellerOrdersClient.tsx",
        "src/components/seller/SellerOrderClient.tsx",
      ]) {
        const src = stripComments(readWorkspaceFile(componentPath));
        expect(src, `${componentPath} must use safeParseJson`).toContain(
          "safeParseJson"
        );
        expect(src, `${componentPath} must not call raw .json()`).not.toMatch(
          /\.json\s*\(/
        );
        expect(src).not.toContain("@clerk/nextjs");
      }

      const cartProvider = readWorkspaceFile(
        "src/components/cart/CartProvider.tsx"
      );
      expect(cartProvider).toContain("udyamsaheli_cart_v1");

      const sellerLayout = readWorkspaceFile("src/app/seller/layout.tsx");
      expect(sellerLayout).toContain("/seller/orders");
      expect(sellerLayout).toContain('t("orders")');

      const alertBanner = readWorkspaceFile(
        "src/components/seller/SellerAlertBanner.tsx"
      );
      expect(alertBanner).toContain("Notification.requestPermission()");
      expect(alertBanner).toContain("pushManager.subscribe");
      expect(alertBanner).not.toContain("63016");
    });

    it("preserves Slice 1b namespaces and verifies full EN/HI sellerOrders + alertBanner parity", () => {
      const enRaw = JSON.parse(
        readWorkspaceFile("messages/en.json")
      ) as Record<string, unknown>;
      const hiRaw = JSON.parse(
        readWorkspaceFile("messages/hi.json")
      ) as Record<string, unknown>;

      expect(Object.keys(enRaw).sort()).toEqual([
        "common",
        "gallery",
        "nav",
        "products",
        "profile",
      ]);
      expect(Object.keys(hiRaw).sort()).toEqual([
        "common",
        "gallery",
        "nav",
        "products",
        "profile",
      ]);

      const enFlat = collectFlatMessages(enRaw);
      const hiFlat = collectFlatMessages(hiRaw);
      expect(Object.keys(hiFlat).sort()).toEqual(Object.keys(enFlat).sort());

      expect(enFlat["nav.orders"]).toBe("Orders");
      expect(hiFlat["nav.orders"]).toMatch(/[\u0900-\u097F]/);

      expect(enFlat["common.alertBanner.enable"]).toBe("Enable notifications");
      expect(hiFlat["common.alertBanner.enable"]).toMatch(/[\u0900-\u097F]/);

      expect(enFlat["common.sellerOrders.detail.messageOnWhatsapp"]).toBe(
        "Message customer on WhatsApp"
      );
      expect(hiFlat["common.sellerOrders.detail.messageOnWhatsapp"]).toMatch(
        /[\u0900-\u097F]/
      );

      for (const key of Object.keys(enFlat)) {
        if (
          key.startsWith("common.sellerOrders.") ||
          key.startsWith("common.alertBanner.")
        ) {
          expect(extractPlaceholders(hiFlat[key])).toEqual(
            extractPlaceholders(enFlat[key])
          );
          expect(hiFlat[key].trim().length).toBeGreaterThan(0);
        }
      }
    });
  });
});
