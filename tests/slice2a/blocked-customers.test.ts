import fs from "node:fs";
import path from "node:path";
import type { OrderStatus } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  NO_STORE_HEADERS,
  createOrdersHandler,
} from "@/app/api/v1/orders/handler";
import { createBlockedCustomersHandler } from "@/app/api/v1/seller/blocked-customers/handler";
import { createBlockedCustomerItemHandler } from "@/app/api/v1/seller/blocked-customers/[id]/handler";
import { AccountDeactivatedError } from "@/lib/http";
import type { OrderDtoInput } from "@/lib/order-dto";
import {
  BLOCKED_AUTO_CANCEL_REASON,
  OrderServiceError,
  type BlockCustomerDeps,
  type BlockCustomerTx,
  type CreateOrderDeps,
  type ListBlockedCustomersDeps,
  type UnblockCustomerDeps,
  validateCheckoutPreconditions,
} from "@/lib/orders-service";
import type { AuthUser } from "@/lib/auth";

const ROOT = process.cwd();

interface InMemoryBlockedRecord {
  id: string;
  storefrontId: string;
  customerId: string;
  customerPhone: string;
  reason: string;
  createdAt: Date;
}

interface InMemoryOrder {
  id: string;
  storefrontId: string;
  customerId: string;
  customerPhone: string;
  status: OrderStatus;
  cancelledBy: "SELLER" | "CUSTOMER" | "SYSTEM" | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
}

function makeBlockingHarness(options?: {
  sellerActive?: boolean;
  sellerHasStore?: boolean;
  sellerAuth?: AuthUser | null;
}) {
  const storefront =
    options?.sellerHasStore === false
      ? null
      : {
          id: "sf_1",
          userId: "seller_1",
          slug: "meera-rasoi",
          name: "Meera's Rasoi",
          isActive: options?.sellerActive ?? true,
          acceptingOrders: true,
          whatsappVerifiedAt: new Date("2026-01-01T00:00:00Z"),
          whatsappNumber: "+919876543210",
          paymentPolicy: "FULL_ON_PICKUP" as const,
          advancePercent: null,
        };

  const users = [
    { id: "seller_1", clerkUserId: "clk_seller", loginPhone: "+919876543210" },
    { id: "cust_1", clerkUserId: "clk_cust_1", loginPhone: "+919811112222" },
    { id: "cust_2", clerkUserId: "clk_cust_2", loginPhone: "+919811112222" }, // new account sharing blocked phone
    { id: "cust_3", clerkUserId: "clk_cust_3", loginPhone: "+919833334444" },
  ];

  const orders: InMemoryOrder[] = [
    {
      id: "ord_pending_1",
      storefrontId: "sf_1",
      customerId: "cust_1",
      customerPhone: "+919811112222",
      status: "PENDING",
      cancelledBy: null,
      cancelledAt: null,
      cancelReason: null,
    },
    {
      id: "ord_pending_other_store",
      storefrontId: "sf_other",
      customerId: "cust_1",
      customerPhone: "+919811112222",
      status: "PENDING",
      cancelledBy: null,
      cancelledAt: null,
      cancelReason: null,
    },
    {
      id: "ord_accepted_1",
      storefrontId: "sf_1",
      customerId: "cust_1",
      customerPhone: "+919811112222",
      status: "ACCEPTED",
      cancelledBy: null,
      cancelledAt: null,
      cancelReason: null,
    },
    {
      id: "ord_pending_3",
      storefrontId: "sf_1",
      customerId: "cust_3",
      customerPhone: "+919833334444",
      status: "PENDING",
      cancelledBy: null,
      cancelledAt: null,
      cancelReason: null,
    },
  ];

  const blocked: InMemoryBlockedRecord[] = [];
  let blockedSeq = 0;

  const sellerAuth: AuthUser | null =
    options && "sellerAuth" in options
      ? options.sellerAuth ?? null
      : {
          clerkUserId: "clk_seller",
          name: "Meera",
          verifiedPhone: "+919876543210",
        };

  const listDeps: ListBlockedCustomersDeps = {
    getAuthUser: async () => sellerAuth,
    upsertUser: async () => ({ id: "seller_1" }),
    findSellerStorefront: async (userId) =>
      storefront && storefront.userId === userId
        ? { id: storefront.id, userId: storefront.userId, isActive: storefront.isActive }
        : null,
    findBlockedCustomersByStorefront: async (storefrontId) =>
      blocked.filter((b) => b.storefrontId === storefrontId),
  };

  const blockDeps: BlockCustomerDeps = {
    getAuthUser: async () => sellerAuth,
    upsertUser: async () => ({ id: "seller_1" }),
    findSellerStorefront: async (userId) =>
      storefront && storefront.userId === userId
        ? { id: storefront.id, userId: storefront.userId, isActive: storefront.isActive }
        : null,
    now: () => new Date("2026-06-01T12:00:00Z"),
    runBlockTransaction: async (fn) => {
      const tx: BlockCustomerTx = {
        findOrderOnStorefront: async (sfId, orderId) => {
          const found = orders.find(
            (o) => o.id === orderId && o.storefrontId === sfId
          );
          return found
            ? { customerId: found.customerId, customerPhone: found.customerPhone }
            : null;
        },
        findUserById: async (userId) => {
          const u = users.find((x) => x.id === userId);
          return u ? { id: u.id, loginPhone: u.loginPhone } : null;
        },
        findLatestCustomerOrderPhone: async (sfId, customerId) => {
          const match = [...orders]
            .reverse()
            .find((o) => o.storefrontId === sfId && o.customerId === customerId);
          return match?.customerPhone ?? null;
        },
        findLatestOrderByPhoneOnStorefront: async (sfId, customerPhone) => {
          const match = [...orders]
            .reverse()
            .find(
              (o) => o.storefrontId === sfId && o.customerPhone === customerPhone
            );
          return match
            ? { customerId: match.customerId, customerPhone: match.customerPhone }
            : null;
        },
        findUserByLoginPhone: async (customerPhone) => {
          const u = users.find((x) => x.loginPhone === customerPhone);
          return u ? { id: u.id, loginPhone: u.loginPhone } : null;
        },
        upsertBlockedCustomer: async ({
          storefrontId,
          customerId,
          customerPhone,
          reason,
        }) => {
          const existing = blocked.find(
            (b) =>
              b.storefrontId === storefrontId && b.customerId === customerId
          );
          if (existing) {
            existing.customerPhone = customerPhone;
            existing.reason = reason;
            return existing;
          }
          blockedSeq += 1;
          const created: InMemoryBlockedRecord = {
            id: `blk_${blockedSeq}`,
            storefrontId,
            customerId,
            customerPhone,
            reason,
            createdAt: new Date("2026-06-01T12:00:00Z"),
          };
          blocked.push(created);
          return created;
        },
        autoCancelPendingOrders: async ({
          storefrontId,
          customerId,
          now,
          cancelReason,
        }) => {
          const cancelledIds: string[] = [];
          for (const ord of orders) {
            if (
              ord.storefrontId === storefrontId &&
              ord.status === "PENDING" &&
              ord.customerId === customerId
            ) {
              ord.status = "CANCELLED";
              ord.cancelledBy = "SELLER";
              ord.cancelledAt = now;
              ord.cancelReason = cancelReason;
              cancelledIds.push(ord.id);
            }
          }
          return cancelledIds;
        },
      };
      return fn(tx);
    },
  };

  const unblockDeps: UnblockCustomerDeps = {
    getAuthUser: async () => sellerAuth,
    upsertUser: async () => ({ id: "seller_1" }),
    findSellerStorefront: async (userId) =>
      storefront && storefront.userId === userId
        ? { id: storefront.id, userId: storefront.userId, isActive: storefront.isActive }
        : null,
    deleteBlockedCustomer: async (sfId, blockedId) => {
      const idx = blocked.findIndex(
        (b) => b.id === blockedId && b.storefrontId === sfId
      );
      if (idx === -1) return false;
      blocked.splice(idx, 1);
      return true;
    },
  };

  const isCustomerBlockedFn = ({
    storefrontId,
    customerId,
    customerPhones,
  }: {
    storefrontId: string;
    customerId: string;
    customerPhones: string[];
  }) =>
    Promise.resolve(
      blocked.some(
        (b) =>
          b.storefrontId === storefrontId &&
          (b.customerId === customerId ||
            customerPhones.includes(b.customerPhone))
      )
    );

  const makeCheckoutHandlerForCustomer = (
    customer: { id: string; clerkUserId: string; phone: string },
    extraMocks?: {
      consumeRateLimit?: CreateOrderDeps["consumeRateLimit"];
      findProductsForCheckout?: (
        storefrontId: string,
        productIds: string[]
      ) => Promise<
        Array<{
          id: string;
          title: string;
          pricePaise: number;
          inStock: boolean;
          isMadeToOrder: boolean;
          deletedAt: Date | null;
        }>
      >;
    }
  ) =>
    createOrdersHandler({
      listDeps: {
        getAuthUser: async () => ({
          clerkUserId: customer.clerkUserId,
          name: "Customer",
          verifiedPhone: customer.phone,
        }),
        upsertUser: async () => ({ id: customer.id }),
        findSellerStorefrontId: async () => null,
        findOrdersPage: async () => [],
      },
      createDeps: {
        getAuthUser: async () => ({
          clerkUserId: customer.clerkUserId,
          name: "Customer",
          verifiedPhone: customer.phone,
        }),
        upsertUser: async () => ({
          id: customer.id,
          name: "Customer",
          loginPhone: customer.phone,
        }),
        findStorefrontForCheckout: async () => storefront,
        isCustomerBlocked: isCustomerBlockedFn,
        findOrderByIdempotencyKey: async () => null,
        consumeRateLimit: extraMocks?.consumeRateLimit ?? (async () => true),
        runCheckoutTransaction: async (fn) =>
          fn({
            acquireAdvisoryLock: async () => undefined,
            findStorefrontForCheckout: async () => storefront,
            isCustomerBlocked: isCustomerBlockedFn,
            findOrderByIdempotencyKey: async () => null,
            countPendingOrdersForCustomerAtStore: async () => 0,
            findProductsForCheckout:
              extraMocks?.findProductsForCheckout ??
              (async () => [
                {
                  id: "prod_1",
                  title: "Pickle",
                  pricePaise: 25000,
                  inStock: true,
                  isMadeToOrder: false,
                  deletedAt: null,
                },
              ]),
            incrementStorefrontOrderCounter: async () => 10,
            createOrderWithNotification: async (data) => {
              const order: OrderDtoInput = {
                id: "ord_new_10",
                storefrontId: data.storefrontId,
                customerId: data.customerId,
                orderNumber: data.orderNumber,
                orderType: "STANDARD",
                fulfillmentType: "PICKUP",
                customerName: data.customerName,
                customerPhone: data.customerPhone,
                preferredPickupTime: data.preferredPickupTime,
                notes: data.notes,
                paymentPolicySnapshot: data.paymentPolicySnapshot,
                advancePercentSnapshot: data.advancePercentSnapshot,
                totalPaise: data.totalPaise,
                upfrontPaise: data.upfrontPaise,
                remainingPaise: data.remainingPaise,
                paymentStatus: "UNPAID",
                status: "PENDING",
                expiresAt: data.expiresAt,
                acceptedAt: null,
                readyAt: null,
                completedAt: null,
                cancelledAt: null,
                cancelledBy: null,
                cancelReason: null,
                refundNote: null,
                createdAt: new Date(),
                storefront: {
                  id: "sf_1",
                  userId: "seller_1",
                  slug: "meera-rasoi",
                  name: "Meera's Rasoi",
                  category: "FOOD_SPICES",
                  locationVisibility: "HOME_BASED",
                  locality: "Malviya Nagar",
                  landmark: "Central Park",
                  fullAddress: "Flat 402",
                  whatsappNumber: "+919876543210",
                  upiId: null,
                },
                items: data.items.map((item, idx) => ({
                  id: `oi_${idx}`,
                  productId: item.productId,
                  titleSnapshot: item.titleSnapshot,
                  unitPricePaise: item.unitPricePaise,
                  quantity: item.quantity,
                })),
              };
              return { order, notificationId: "notif_new_10" };
            },
          }),
      },
    });

  return {
    listHandler: createBlockedCustomersHandler({
      list: listDeps,
      block: blockDeps,
    }),
    itemHandler: createBlockedCustomerItemHandler(unblockDeps),
    makeCheckoutHandlerForCustomer,
    orders,
    blocked,
  };
}

describe("Slice 2a — Blocked Customers, Auto-Cancel (D5-05) & Checkout Pre-Check Oracle (D2-11)", () => {
  describe("1. GET /api/v1/seller/blocked-customers", () => {
    it("returns Cache-Control: private, no-store on 200 and error responses (401/400/403)", async () => {
      const h = makeBlockingHarness();
      const okRes = await h.listHandler.GET();
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("Cache-Control")).toBe(
        NO_STORE_HEADERS["Cache-Control"]
      );
      expect(await okRes.json()).toEqual({ blockedCustomers: [] });

      const unauth = makeBlockingHarness({ sellerAuth: null });
      const res401 = await unauth.listHandler.GET();
      expect(res401.status).toBe(401);
      expect(res401.headers.get("Cache-Control")).toBe("private, no-store");

      const noStore = makeBlockingHarness({ sellerHasStore: false });
      const res400 = await noStore.listHandler.GET();
      expect(res400.status).toBe(400);
      expect(res400.headers.get("Cache-Control")).toBe("private, no-store");

      const inactive = makeBlockingHarness({ sellerActive: false });
      const res403 = await inactive.listHandler.GET();
      expect(res403.status).toBe(403);
      expect(res403.headers.get("Cache-Control")).toBe("private, no-store");

      const deactivatedHandler = createBlockedCustomersHandler({
        list: {
          getAuthUser: async () => ({
            clerkUserId: "clk_s",
            name: "Meera",
            verifiedPhone: "+919876543210",
          }),
          upsertUser: async () => {
            throw new AccountDeactivatedError();
          },
          findSellerStorefront: async () => null,
          findBlockedCustomersByStorefront: async () => [],
        },
        block: {
          getAuthUser: async () => null,
          upsertUser: async () => ({ id: "seller_1" }),
          findSellerStorefront: async () => null,
          runBlockTransaction: async (fn) =>
            fn({} as unknown as BlockCustomerTx),
        },
      });
      const resDeact = await deactivatedHandler.GET();
      expect(resDeact.status).toBe(403);
      expect(resDeact.headers.get("Cache-Control")).toBe("private, no-store");
    });
  });

  describe("2. POST /api/v1/seller/blocked-customers & auto-cancel (D5-05)", () => {
    it("does not cancel another account's order when both give the same pickup number", async () => {
      const h = makeBlockingHarness();
      const shared = h.orders.find((order) => order.id === "ord_pending_3")!;
      shared.customerPhone = h.orders.find((order) => order.id === "ord_pending_1")!.customerPhone;
      const result = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ orderId: "ord_pending_1" }),
        })
      );
      expect(result.status).toBe(201);
      expect((await result.json()).cancelledOrderIds).toEqual(["ord_pending_1"]);
      expect(shared.status).toBe("PENDING");
    });

    it("blocks by orderId and atomically cancels only matching PENDING orders on this storefront", async () => {
      const h = makeBlockingHarness();
      const postRes = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            orderId: "ord_pending_1",
            reason: "Repeated no-show",
          }),
        })
      );
      expect(postRes.status).toBe(201);
      const json = await postRes.json();
      expect(json.blockedCustomer.customerId).toBe("cust_1");
      expect(json.blockedCustomer.customerPhone).toBe("+919811112222");
      expect(json.cancelledOrderIds).toEqual(["ord_pending_1"]);

      const pendingHere = h.orders.find((o) => o.id === "ord_pending_1")!;
      expect(pendingHere.status).toBe("CANCELLED");
      expect(pendingHere.cancelledBy).toBe("SELLER");
      expect(pendingHere.cancelReason).toBe(BLOCKED_AUTO_CANCEL_REASON);

      // ACCEPTED order and other storefront's PENDING order remain untouched
      expect(h.orders.find((o) => o.id === "ord_accepted_1")!.status).toBe(
        "ACCEPTED"
      );
      expect(
        h.orders.find((o) => o.id === "ord_pending_other_store")!.status
      ).toBe("PENDING");
      expect(h.orders.find((o) => o.id === "ord_pending_3")!.status).toBe(
        "PENDING"
      );
    });

    it("supports blocking by normalized 10-digit customerPhone and by customerId", async () => {
      const h = makeBlockingHarness();

      const byPhone = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            customerPhone: "9833334444",
            reason: "Abusive messages",
          }),
        })
      );
      expect(byPhone.status).toBe(201);
      const byPhoneJson = await byPhone.json();
      expect(byPhoneJson.blockedCustomer.customerId).toBe("cust_3");
      expect(byPhoneJson.blockedCustomer.customerPhone).toBe("+919833334444");
      expect(byPhoneJson.cancelledOrderIds).toEqual(["ord_pending_3"]);

      const byId = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            customerId: "cust_1",
            reason: "Updated block reason",
          }),
        })
      );
      expect(byId.status).toBe(201);
      expect((await byId.json()).blockedCustomer.reason).toBe(
        "Updated block reason"
      );
    });

    it("rejects self-block, invalid JSON/phone, missing identifiers, and unknown targets", async () => {
      const h = makeBlockingHarness();

      const badJson = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          body: "{broken",
        })
      );
      expect(badJson.status).toBe(400);

      const emptyBody = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: "no identifier" }),
        })
      );
      expect(emptyBody.status).toBe(400);

      const invalidPhone = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customerPhone: "12345" }),
        })
      );
      expect(invalidPhone.status).toBe(400);

      const selfBlock = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customerId: "seller_1" }),
        })
      );
      expect(selfBlock.status).toBe(400);
      expect((await selfBlock.json()).error).toBe("You cannot block yourself");

      const notFoundOrder = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ orderId: "ord_missing" }),
        })
      );
      expect(notFoundOrder.status).toBe(404);

      const notFoundPhone = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customerPhone: "+919999988888" }),
        })
      );
      expect(notFoundPhone.status).toBe(404);
    });
  });

  describe("3. DELETE /api/v1/seller/blocked-customers/[id] & checkout re-enablement", () => {
    it("blocks checkout by customerId or shared phone before rate-limits/stock, and unblocking restores checkout", async () => {
      const h = makeBlockingHarness();

      const blockRes = await h.listHandler.POST(
        new Request("http://localhost/api/v1/seller/blocked-customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ orderId: "ord_pending_1" }),
        })
      );
      expect(blockRes.status).toBe(201);
      const blockedId = (await blockRes.json()).blockedCustomer.id as string;

      const rateMock = vi.fn(async () => false);
      const productMock = vi.fn(async () => []);

      // 1. Original customerId blocked -> 403 uniform oracle before rate limit / stock
      const cust1Checkout = h.makeCheckoutHandlerForCustomer(
        { id: "cust_1", clerkUserId: "clk_1", phone: "+919899999999" },
        { consumeRateLimit: rateMock, findProductsForCheckout: productMock }
      );
      const blockedByIdRes = await cust1Checkout.POST(
        new Request("http://localhost/api/v1/orders", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            storefrontId: "sf_1",
            items: [{ productId: "prod_1", quantity: 1 }],
            idempotencyKey: "idem_blk_id",
          }),
        })
      );
      expect(blockedByIdRes.status).toBe(403);
      expect(await blockedByIdRes.json()).toEqual({
        error: "Seller is currently not accepting orders",
      });
      expect(rateMock).not.toHaveBeenCalled();
      expect(productMock).not.toHaveBeenCalled();

      // The pickup number is blocked even when the account login phone is different.
      const cust2Checkout = h.makeCheckoutHandlerForCustomer({
        id: "cust_2",
        clerkUserId: "clk_2",
        phone: "+919877665544",
      });
      const blockedByPhoneRes = await cust2Checkout.POST(
        new Request("http://localhost/api/v1/orders", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            storefrontId: "sf_1",
            items: [{ productId: "prod_1", quantity: 1 }],
            customerPhone: "9811112222",
            idempotencyKey: "idem_blk_phone",
          }),
        })
      );
      expect(blockedByPhoneRes.status).toBe(403);
      expect((await blockedByPhoneRes.json()).error).toBe(
        "Seller is currently not accepting orders"
      );

      // Direct pure validateCheckoutPreconditions check
      expect(() =>
        validateCheckoutPreconditions({
          isActive: true,
          acceptingOrders: true,
          whatsappVerifiedAt: new Date(),
          isBlocked: true,
        })
      ).toThrow(OrderServiceError);

      // 3. Unblock missing/blank ID returns 404
      const missingDel = await h.itemHandler.DELETE(
        new Request("http://localhost/api/v1/seller/blocked-customers/missing", {
          method: "DELETE",
        }),
        "missing"
      );
      expect(missingDel.status).toBe(404);

      const blankDel = await h.itemHandler.DELETE(
        new Request("http://localhost/api/v1/seller/blocked-customers/%20", {
          method: "DELETE",
        }),
        "   "
      );
      expect(blankDel.status).toBe(404);

      // 4. Unblock real entry succeeds and restores checkout
      const okDel = await h.itemHandler.DELETE(
        new Request(
          `http://localhost/api/v1/seller/blocked-customers/${blockedId}`,
          { method: "DELETE" }
        ),
        blockedId
      );
      expect(okDel.status).toBe(200);
      expect(await okDel.json()).toEqual({ ok: true });

      const unblockedCheckout = h.makeCheckoutHandlerForCustomer({
        id: "cust_1",
        clerkUserId: "clk_1",
        phone: "+919811112222",
      });
      const restoredRes = await unblockedCheckout.POST(
        new Request("http://localhost/api/v1/orders", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            storefrontId: "sf_1",
            items: [{ productId: "prod_1", quantity: 1 }],
            idempotencyKey: "idem_restored",
          }),
        })
      );
      expect(restoredRes.status).toBe(201);
    });
  });

  describe("4. Static Prisma wiring audit", () => {
    it("wires route handlers to createPrismaBlockedCustomersDeps and restricts auto-cancel to PENDING", () => {
      const listRoute = fs.readFileSync(
        path.join(ROOT, "src/app/api/v1/seller/blocked-customers/route.ts"),
        "utf8"
      );
      expect(listRoute).toContain("createPrismaBlockedCustomersDeps");

      const itemRoute = fs.readFileSync(
        path.join(
          ROOT,
          "src/app/api/v1/seller/blocked-customers/[id]/route.ts"
        ),
        "utf8"
      );
      expect(itemRoute).toContain("createPrismaBlockedCustomersDeps");

      const ordersService = fs.readFileSync(
        path.join(ROOT, "src/lib/orders-service.ts"),
        "utf8"
      );
      expect(ordersService).toContain("storefrontId_customerId");
      expect(ordersService).toContain('status: "PENDING"');
      expect(ordersService).toContain("BLOCKED_AUTO_CANCEL_REASON");
    });
  });
});
