import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  NO_STORE_HEADERS,
  createOrdersHandler,
} from "@/app/api/v1/orders/handler";
import {
  ORDER_CAPS,
  calculateOrderSplit,
  computePayloadHash,
} from "@/lib/domain";
import { AccountDeactivatedError } from "@/lib/http";
import type { OrderDtoInput } from "@/lib/order-dto";
import type {
  CheckoutExistingOrderRecord,
  CheckoutProductRecord,
  CheckoutStorefrontRecord,
  CheckoutTx,
  CreateOrderDeps,
  CreateOrderPersistInput,
  ListOrdersDeps,
} from "@/lib/orders-service";
import {
  WHATSAPP_ALERT_MAX_LENGTH,
  buildSellerOrderAlertMessage,
} from "@/lib/whatsapp";
import type { AuthUser } from "@/lib/auth";

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function makeStorefront(
  overrides: Partial<CheckoutStorefrontRecord> = {}
): CheckoutStorefrontRecord {
  return {
    id: "sf_1",
    userId: "seller_1",
    slug: "meera-rasoi",
    name: "Meera's Rasoi",
    isActive: true,
    acceptingOrders: true,
    whatsappVerifiedAt: new Date("2026-01-10T00:00:00Z"),
    whatsappNumber: "+919876543210",
    paymentPolicy: "ADVANCE_PERCENT",
    advancePercent: 30,
    ...overrides,
  };
}

function makeDefaultProducts(): CheckoutProductRecord[] {
  return [
    {
      id: "prod_1",
      title: "Mango Pickle 500g",
      pricePaise: 25000,
      inStock: true,
      isMadeToOrder: false,
      deletedAt: null,
    },
    {
      id: "prod_2",
      title: "Besan Laddu",
      pricePaise: 30000,
      inStock: false,
      isMadeToOrder: true,
      deletedAt: null,
    },
    {
      id: "prod_oos",
      title: "Out of Stock Item",
      pricePaise: 10000,
      inStock: false,
      isMadeToOrder: false,
      deletedAt: null,
    },
    {
      id: "prod_deleted",
      title: "Deleted Item",
      pricePaise: 10000,
      inStock: true,
      isMadeToOrder: false,
      deletedAt: new Date("2026-01-01T00:00:00Z"),
    },
  ];
}

function makeHarness(options?: {
  authUser?: AuthUser | null;
  loginPhone?: string | null;
  storefront?: CheckoutStorefrontRecord | null;
  products?: CheckoutProductRecord[];
  blockedCustomerIds?: string[];
  initialPendingCount?: number;
  rateLimitOverrides?: Record<string, boolean>;
  nowMs?: number;
  scheduleAfter?: (task: () => Promise<void> | void) => void;
  sendOrderNotification?: (notificationId: string) => Promise<unknown>;
  upsertUserImpl?: (
    authUser: AuthUser
  ) => Promise<{ id: string; name: string; loginPhone: string | null }>;
}) {
  const storefront =
    options?.storefront === undefined ? makeStorefront() : options.storefront;
  const products = options?.products ?? makeDefaultProducts();
  const blockedIds = new Set(options?.blockedCustomerIds ?? []);
  const ordersByIdempotency = new Map<string, CheckoutExistingOrderRecord>();
  const allOrders: OrderDtoInput[] = [];
  const afterTasks: Array<() => Promise<void> | void> = [];
  const sentNotifications: string[] = [];
  const rateLimits = new Map<string, number>();

  let orderCounter = 0;
  let pendingCount = options?.initialPendingCount ?? 0;
  const fixedNow = new Date(options?.nowMs ?? Date.UTC(2026, 5, 1, 10, 0, 0));

  const authUser: AuthUser | null =
    options && "authUser" in options
      ? options.authUser ?? null
      : {
          clerkUserId: "clk_cust_1",
          name: "Asha Devi",
          verifiedPhone: "+919811112222",
        };

  const userRecord = {
    id: "cust_1",
    name: authUser?.name ?? "Asha Devi",
    loginPhone:
      options && "loginPhone" in options
        ? options.loginPhone ?? null
        : authUser?.verifiedPhone ?? null,
  };

  const consumeRateLimitMock = vi.fn(
    async ({ key, limit }: { key: string; limit: number }) => {
      if (options?.rateLimitOverrides && key in options.rateLimitOverrides) {
        return options.rateLimitOverrides[key];
      }
      const next = (rateLimits.get(key) ?? 0) + 1;
      rateLimits.set(key, next);
      return next <= limit;
    }
  );

  const findProductsMock = vi.fn(
    async (storefrontId: string, productIds: string[]) => {
      if (!storefront || storefront.id !== storefrontId) return [];
      const wanted = new Set(productIds);
      return products.filter((p) => wanted.has(p.id));
    }
  );

  const findOrderByIdempotencyKeyMock = vi.fn(
    async (customerId: string, key: string) =>
      ordersByIdempotency.get(`${customerId}:${key}`) ?? null
  );

  const createDeps: CreateOrderDeps = {
    getAuthUser: async () => authUser,
    upsertUser: options?.upsertUserImpl ?? (async () => userRecord),
    findStorefrontForCheckout: async (id) =>
      storefront && storefront.id === id ? storefront : null,
    isCustomerBlocked: async ({ customerId }) => blockedIds.has(customerId),
    findOrderByIdempotencyKey: findOrderByIdempotencyKeyMock,
    consumeRateLimit: consumeRateLimitMock,
    now: () => fixedNow,
    runCheckoutTransaction: async (fn) => {
      const tx: CheckoutTx = {
        acquireAdvisoryLock: async () => undefined,
        findStorefrontForCheckout: async (id) =>
          storefront && storefront.id === id ? storefront : null,
        isCustomerBlocked: async ({ customerId }) => blockedIds.has(customerId),
        findOrderByIdempotencyKey: findOrderByIdempotencyKeyMock,
        countPendingOrdersForCustomerAtStore: async () => pendingCount,
        findProductsForCheckout: findProductsMock,
        incrementStorefrontOrderCounter: async () => {
          orderCounter += 1;
          return orderCounter;
        },
        createOrderWithNotification: async (data: CreateOrderPersistInput) => {
          const orderId = `ord_${data.orderNumber}`;
          const notificationId = `notif_${data.orderNumber}`;
          const order: OrderDtoInput = {
            id: orderId,
            storefrontId: data.storefrontId,
            customerId: data.customerId,
            orderNumber: data.orderNumber,
            orderType: "STANDARD",
            fulfillmentType: data.fulfillmentType,
            deliveryPincode: data.deliveryPincode,
            deliveryAddress: data.deliveryAddress,
            deliveryFeePaise: data.deliveryFeePaise,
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
            createdAt: fixedNow,
            storefront: {
              id: storefront!.id,
              userId: storefront!.userId,
              slug: storefront!.slug,
              name: storefront!.name,
              category: "FOOD_SPICES",
              locationVisibility: "HOME_BASED",
              locality: "Malviya Nagar",
              landmark: "Near Central Park",
              fullAddress: "Flat 402, Shanti Residency",
              whatsappNumber: storefront!.whatsappNumber,
              upiId: "meera@okaxis",
            },
            items: data.items.map((item, idx) => ({
              id: `oi_${data.orderNumber}_${idx + 1}`,
              productId: item.productId,
              titleSnapshot: item.titleSnapshot,
              unitPricePaise: item.unitPricePaise,
              quantity: item.quantity,
            })),
          };
          ordersByIdempotency.set(`${data.customerId}:${data.idempotencyKey}`, {
            ...order,
            payloadHash: data.payloadHash,
          });
          allOrders.push(order);
          pendingCount += 1;
          return { order, notificationId };
        },
      };
      return fn(tx);
    },
  };

  const listDeps: ListOrdersDeps = {
    getAuthUser: async () => authUser,
    upsertUser: options?.upsertUserImpl ?? (async () => ({ id: userRecord.id })),
    findSellerStorefrontId: async (userId) =>
      storefront && storefront.userId === userId ? storefront.id : null,
    findOrdersPage: async ({ role, userId, storefrontId, status, limit, cursor }) => {
      let filtered = allOrders.filter((o) =>
        role === "seller"
          ? o.storefrontId === storefrontId
          : o.customerId === userId
      );
      if (status) {
        filtered = filtered.filter((o) => o.status === status);
      }
      if (cursor) {
        const idx = filtered.findIndex((o) => o.id === cursor);
        filtered = idx >= 0 ? filtered.slice(idx + 1) : [];
      }
      return filtered.slice(0, limit);
    },
  };

  const sendOrderNotification =
    options?.sendOrderNotification ??
    vi.fn(async (notificationId: string) => {
      sentNotifications.push(notificationId);
      return { claimed: true, sent: true };
    });

  const scheduleAfter =
    options?.scheduleAfter ??
    ((task: () => Promise<void> | void) => {
      afterTasks.push(task);
    });

  const handler = createOrdersHandler({
    listDeps,
    createDeps,
    notifySeller: sendOrderNotification,
    scheduleAfter,
  });

  return {
    handler,
    createDeps,
    listDeps,
    allOrders,
    afterTasks,
    sentNotifications,
    sendOrderNotification,
    consumeRateLimitMock,
    findProductsMock,
    findOrderByIdempotencyKeyMock,
    getOrderCounter: () => orderCounter,
    ordersByIdempotency,
  };
}

function postOrderRequest(body: unknown) {
  return new Request("http://localhost/api/v1/orders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("Slice 2a — Checkout, Idempotency, Drift, Pagination & WhatsApp Alert", () => {
  describe("1. Auth, pickup contact, deactivation & payload validation", () => {
    it("returns 401 when unauthenticated", async () => {
      const { handler } = makeHarness({ authUser: null });
      const res = await handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_1",
        })
      );
      expect(res.status).toBe(401);
    });

    it("returns 403 when user account is deactivated", async () => {
      const { handler } = makeHarness({
        upsertUserImpl: async () => {
          throw new AccountDeactivatedError();
        },
      });
      const res = await handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_deact",
        })
      );
      expect(res.status).toBe(403);
    });

    it("accepts email-only accounts and binds retries to the normalized pickup contact", async () => {
      const h = makeHarness({
        authUser: { clerkUserId: "clk_email", name: "Asha", verifiedPhone: null },
      });
      const payload = {
        storefrontId: "sf_1",
        items: [{ productId: "prod_1", quantity: 1 }],
        idempotencyKey: "email-only",
      };
      const submit = (customerPhone: unknown) =>
        h.handler.POST(postOrderRequest({ ...payload, customerPhone }));
      const first = await submit("98765 43210");
      expect(first.status).toBe(201);
      expect((await first.json()).order).not.toHaveProperty("customerPhone");
      expect(h.allOrders[0].customerPhone).toBe("+919876543210");
      expect((await submit("+91-9876543210")).status).toBe(200);
      expect((await submit("9811112222")).status).toBe(409);
      expect(h.getOrderCounter()).toBe(1);
      expect(h.afterTasks).toHaveLength(1);
      expect(h.allOrders[0].customerId).toBe("cust_1");
    });

    it("uses a different pickup number without replacing the verified account phone", async () => {
      const h = makeHarness();
      const result = await h.handler.POST(postOrderRequest({
        storefrontId: "sf_1",
        items: [{ productId: "prod_1", quantity: 1 }],
        idempotencyKey: "contact_override",
        customerPhone: "+91 98765 43210",
      }));
      expect(result.status).toBe(201);
      expect(h.allOrders[0].customerPhone).toBe("+919876543210");
      expect(h.allOrders[0].customerId).toBe("cust_1");
    });

    it("rejects explicit invalid contacts even if a verified login number exists", async () => {
      const h = makeHarness();
      for (const customerPhone of ["", "12345", "1234567890", "+14155552671", "+9198765432101", "987654321x", null, 9876543210]) {
        const response = await h.handler.POST(postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "invalid-contact",
          customerPhone,
        }));
        expect(response.status).toBe(400);
      }
      expect(h.getOrderCounter()).toBe(0);
      expect(h.consumeRateLimitMock).not.toHaveBeenCalled();
    });

    it("requires a valid pickup contact if no verified number is available", async () => {
      const noPhone = makeHarness({
        authUser: {
          clerkUserId: "clk_1",
          name: "Asha",
          verifiedPhone: null,
        },
      });
      const res1 = await noPhone.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_nophone",
        })
      );
      expect(res1.status).toBe(400);
      expect((await res1.json()).code).toBe("INVALID_PICKUP_PHONE");

      const badPhone = makeHarness({
        authUser: {
          clerkUserId: "clk_1",
          name: "Asha",
          verifiedPhone: "+911234567890",
        },
      });
      const res2 = await badPhone.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_badphone",
        })
      );
      expect(res2.status).toBe(400);
    });

    it("returns 400 on invalid JSON, empty items, >25 line items, and qty > 50", async () => {
      const { handler } = makeHarness();

      const invalidJson = await handler.POST(postOrderRequest("{bad-json"));
      expect(invalidJson.status).toBe(400);

      const emptyItems = await handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [],
          idempotencyKey: "idem_empty",
        })
      );
      expect(emptyItems.status).toBe(400);

      const tooManyLines = await handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: Array.from(
            { length: ORDER_CAPS.MAX_LINE_ITEMS_PER_ORDER + 1 },
            (_, idx) => ({
              productId: `p_${idx}`,
              quantity: 1,
            })
          ),
          idempotencyKey: "idem_lines",
        })
      );
      expect(tooManyLines.status).toBe(400);

      const tooMuchQty = await handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [
            { productId: "prod_1", quantity: ORDER_CAPS.MAX_ITEM_QUANTITY + 1 },
          ],
          idempotencyKey: "idem_qty",
        })
      );
      expect(tooMuchQty.status).toBe(400);
    });
  });

  describe("2. Pre-check oracle (D2-11), self-order & product/total guards (D4-01, D4-02)", () => {
    it("returns 404 for unknown storefront and 403 for self-ordering", async () => {
      const missing = makeHarness({ storefront: null });
      const res404 = await missing.handler.POST(
        postOrderRequest({
          storefrontId: "sf_missing",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_404",
        })
      );
      expect(res404.status).toBe(404);

      const selfStore = makeHarness({
        storefront: makeStorefront({ userId: "cust_1" }),
      });
      const resSelf = await selfStore.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_self",
        })
      );
      expect(resSelf.status).toBe(403);
      expect((await resSelf.json()).error).toBe(
        "You cannot place an order on your own shop"
      );
    });

    it("returns identical 403 oracle before rate-limits and stock checks for new keys for inactive, paused, unverified, or blocked stores", async () => {
      const scenarios = [
        { storefront: makeStorefront({ isActive: false }) },
        { storefront: makeStorefront({ acceptingOrders: false }) },
        { storefront: makeStorefront({ whatsappVerifiedAt: null }) },
        { blockedCustomerIds: ["cust_1"] },
      ];

      const bodies: string[] = [];
      for (const scenario of scenarios) {
        const h = makeHarness({
          ...scenario,
          rateLimitOverrides: { "order_user:cust_1": false },
        });
        const res = await h.handler.POST(
          postOrderRequest({
            storefrontId: "sf_1",
            items: [{ productId: "prod_oos", quantity: 1 }],
            idempotencyKey: "idem_oracle",
          })
        );
        expect(res.status).toBe(403);
        const text = await res.text();
        bodies.push(text);
        expect(JSON.parse(text)).toEqual({
          error: "Seller is currently not accepting orders",
        });
        expect(h.consumeRateLimitMock).not.toHaveBeenCalled();
        expect(h.findProductsMock).not.toHaveBeenCalled();
        expect(h.findOrderByIdempotencyKeyMock).toHaveBeenCalledWith("cust_1", "idem_oracle");
      }
      expect(new Set(bodies).size).toBe(1);
    });

    it("rejects duplicate productId (D4-02), deleted/out-of-stock products, and > MAX_ORDER_TOTAL_PAISE (D4-01)", async () => {
      const h = makeHarness({
        products: [
          ...makeDefaultProducts(),
          {
            id: "prod_huge",
            title: "Luxury Hamper",
            pricePaise: ORDER_CAPS.MAX_ORDER_TOTAL_PAISE,
            inStock: true,
            isMadeToOrder: false,
            deletedAt: null,
          },
        ],
      });

      const dupRes = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [
            { productId: "prod_1", quantity: 1 },
            { productId: "prod_1", quantity: 2 },
          ],
          idempotencyKey: "idem_dup",
        })
      );
      expect(dupRes.status).toBe(400);
      expect((await dupRes.json()).error).toContain("Duplicate productId");

      const oosRes = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_oos", quantity: 1 }],
          idempotencyKey: "idem_oos",
        })
      );
      expect(oosRes.status).toBe(400);

      const deletedRes = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_deleted", quantity: 1 }],
          idempotencyKey: "idem_del",
        })
      );
      expect(deletedRes.status).toBe(400);

      const overflowRes = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_huge", quantity: 2 }],
          idempotencyKey: "idem_overflow",
        })
      );
      expect(overflowRes.status).toBe(400);
      expect((await overflowRes.json()).error).toContain("maximum allowed limit");
    });

    it("allows made-to-order products even when inStock is false", async () => {
      const h = makeHarness();
      const res = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_2", quantity: 2 }],
          idempotencyKey: "idem_mto",
        })
      );
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.order.totalPaise).toBe(60000);
      expect(body.order.upfrontPaise).toBe(18000);
      expect(body.order.remainingPaise).toBe(42000);
    });
  });

  describe("3. Integer paise split, CART_DRIFT (D1-10), idempotency replay & after() notification", () => {
    it("checks seller PIN fees before splitting payment and prevents pickup at a delivery-only shop", async () => {
      const storefront = makeStorefront({
        pickupEnabled: false,
        deliveryFees: [{ pincode: "500001", feePaise: 2500 }, { pincode: "500002", feePaise: 0 }],
      });
      const payload = {
        storefrontId: "sf_1", items: [{ productId: "prod_1", quantity: 1 }],
        idempotencyKey: "delivery-test-1", fulfillmentType: "DELIVERY",
        deliveryPincode: "500001", deliveryAddress: "25 Test Lane, Hyderabad",
        expectedDeliveryFeePaise: 2500, expectedTotalPaise: 27500,
      };
      const place = (changes: Record<string, unknown>) => makeHarness({ storefront }).handler.POST(
        postOrderRequest({ ...payload, ...changes })
      );
      const paid = await place({});
      expect(paid.status).toBe(201);
      expect((await paid.json()).order).toMatchObject({
        fulfillmentType: "DELIVERY", totalPaise: 27500, upfrontPaise: 8250, remainingPaise: 19250,
        deliveryPincode: "500001", deliveryAddress: payload.deliveryAddress, deliveryFeePaise: 2500,
      });
      expect((await place({ fulfillmentType: "PICKUP", expectedTotalPaise: 25000 })).status).toBe(409);
      expect((await place({ deliveryPincode: "500003" })).status).toBe(409);
      expect((await place({ deliveryAddress: " " })).status).toBe(400);
      expect((await place({ expectedDeliveryFeePaise: 0, expectedTotalPaise: 25000 })).status).toBe(409);
      expect((await place({ deliveryPincode: "500002", expectedDeliveryFeePaise: 0, expectedTotalPaise: 25000 })).status).toBe(201);
    });

    it("computes exact integer split across all payment policies and detects CART_DRIFT (409)", async () => {
      const policies: Array<{
        policy: "FULL_ON_PICKUP" | "ADVANCE_PERCENT" | "FULL_UPFRONT";
        advancePercent: number | null;
        pricePaise: number;
      }> = [
        { policy: "FULL_ON_PICKUP", advancePercent: null, pricePaise: 10001 },
        { policy: "ADVANCE_PERCENT", advancePercent: 33, pricePaise: 10001 },
        { policy: "FULL_UPFRONT", advancePercent: null, pricePaise: 10001 },
      ];

      for (const cfg of policies) {
        const expected = calculateOrderSplit(
          cfg.pricePaise,
          cfg.policy,
          cfg.advancePercent
        );
        expect(expected.upfrontPaise + expected.remainingPaise).toBe(
          cfg.pricePaise
        );

        const h = makeHarness({
          storefront: makeStorefront({
            paymentPolicy: cfg.policy,
            advancePercent: cfg.advancePercent,
          }),
          products: [
            {
              id: "prod_split",
              title: "Special Item",
              pricePaise: cfg.pricePaise,
              inStock: true,
              isMadeToOrder: false,
              deletedAt: null,
            },
          ],
        });

        const okRes = await h.handler.POST(
          postOrderRequest({
            storefrontId: "sf_1",
            items: [{ productId: "prod_split", quantity: 1 }],
            idempotencyKey: `idem_${cfg.policy}`,
            expectedTotalPaise: cfg.pricePaise,
            expectedPaymentPolicy: cfg.policy,
          })
        );
        expect(okRes.status).toBe(201);
        const okJson = await okRes.json();
        expect(okJson.order.upfrontPaise).toBe(expected.upfrontPaise);
        expect(okJson.order.remainingPaise).toBe(expected.remainingPaise);
      }

      const driftHarness = makeHarness();
      const priceDrift = await driftHarness.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_drift_price",
          expectedTotalPaise: 24000,
          expectedPaymentPolicy: "ADVANCE_PERCENT",
        })
      );
      expect(priceDrift.status).toBe(409);
      expect(await priceDrift.json()).toEqual({
        error: "Store prices or payment policy changed. Please review your cart.",
        code: "CART_DRIFT",
      });

      const policyDrift = await driftHarness.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_drift_policy",
          expectedTotalPaise: 25000,
          expectedPaymentPolicy: "FULL_ON_PICKUP",
        })
      );
      expect(policyDrift.status).toBe(409);
      expect((await policyDrift.json()).code).toBe("CART_DRIFT");
      const percentageDrift = await driftHarness.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_drift_advance",
          expectedAdvancePercent: 44,
        })
      );
      expect(percentageDrift.status).toBe(409);
      expect((await percentageDrift.json()).code).toBe("CART_DRIFT");
      expect(driftHarness.getOrderCounter()).toBe(0);
    });

    it("recovers a committed order after the seller pauses checkout", async () => {
      const storefront = makeStorefront();
      const h = makeHarness({ storefront });
      const payload = {
        storefrontId: storefront.id,
        items: [{ productId: "prod_1", quantity: 1 }],
        idempotencyKey: "retry_after_pause",
      };
      const created = await h.handler.POST(postOrderRequest(payload));
      expect(created.status).toBe(201);
      storefront.acceptingOrders = false;
      const replay = await h.handler.POST(postOrderRequest(payload));
      expect(replay.status).toBe(200);
      expect((await replay.json()).order.id).toBe((await created.json()).order.id);
      expect(h.getOrderCounter()).toBe(1);
      expect(h.afterTasks).toHaveLength(1);
    });

    it("replays identical idempotencyKey (even with reordered items) as 200 without re-notifying, and rejects changed payload with 409", async () => {
      const h = makeHarness();
      const res1 = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [
            { productId: "prod_1", quantity: 1 },
            { productId: "prod_2", quantity: 2 },
          ],
          notes: "Pack separately",
          idempotencyKey: "idem_same_1",
        })
      );
      expect(res1.status).toBe(201);
      const body1 = await res1.json();
      expect(h.getOrderCounter()).toBe(1);
      expect(h.afterTasks).toHaveLength(1);

      // Run scheduled after() notification task
      await h.afterTasks[0]();
      expect(h.sentNotifications).toEqual([body1.order.id]);

      // Replay with reversed item array order -> canonical hash matches -> 200
      const res2 = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [
            { productId: "prod_2", quantity: 2 },
            { productId: "prod_1", quantity: 1 },
          ],
          notes: "Pack separately",
          idempotencyKey: "idem_same_1",
        })
      );
      expect(res2.status).toBe(200);
      const body2 = await res2.json();
      expect(body2.order.id).toBe(body1.order.id);
      expect(h.getOrderCounter()).toBe(1);
      expect(h.afterTasks).toHaveLength(1);

      // Different payload on same key -> 409
      const res3 = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 3 }],
          notes: "Pack separately",
          idempotencyKey: "idem_same_1",
        })
      );
      expect(res3.status).toBe(409);
    });

    it("swallows scheduleAfter synchronous throw and async notification failure without failing checkout", async () => {
      const rejectingDispatch = vi.fn(async () => {
        throw new Error("Browser notification failed");
      });
      const h = makeHarness({
        scheduleAfter: () => {
          throw new Error("after() unavailable outside request scope");
        },
        sendOrderNotification: rejectingDispatch,
      });

      const res = await h.handler.POST(
        postOrderRequest({
          storefrontId: "sf_1",
          items: [{ productId: "prod_1", quantity: 1 }],
          idempotencyKey: "idem_after_fallback",
        })
      );
      expect(res.status).toBe(201);
      expect(rejectingDispatch).toHaveBeenCalledWith((await res.json()).order.id);
    });

    it("recovers from P2002 unique violation inside transaction by replaying matching order", async () => {
      const h = makeHarness();
      const firstPayload = {
        storefrontId: "sf_1",
        items: [{ productId: "prod_1", quantity: 1 }],
        idempotencyKey: "idem_p2002",
        notes: "",
        preferredPickupTime: null,
      };
      const firstRes = await h.handler.POST(postOrderRequest(firstPayload));
      expect(firstRes.status).toBe(201);
      const createdBody = await firstRes.json();

      const stored = h.ordersByIdempotency.get("cust_1:idem_p2002")!;
      expect(stored.payloadHash).toBe(computePayloadHash(firstPayload));

      let callCount = 0;
      const raceDeps: CreateOrderDeps = {
        ...h.createDeps,
        findOrderByIdempotencyKey: async (custId, key) => {
          callCount += 1;
          // First check outside tx misses (simulating race), post-P2002 lookup finds it
          if (callCount === 1) return null;
          return h.ordersByIdempotency.get(`${custId}:${key}`) ?? null;
        },
        runCheckoutTransaction: async () => {
          const err = new Error("Unique constraint failed") as Error & {
            code: string;
          };
          err.code = "P2002";
          throw err;
        },
      };

      const raceHandler = createOrdersHandler({
        listDeps: h.listDeps,
        createDeps: raceDeps,
      });
      const raceRes = await raceHandler.POST(postOrderRequest(firstPayload));
      expect(raceRes.status).toBe(200);
      expect((await raceRes.json()).order.id).toBe(createdBody.order.id);
    });
  });

  describe("4. GET /api/v1/orders pagination, role filtering, P2025 fallback & Cache-Control", () => {
    it("paginates orders with cursor, sets Cache-Control: private, no-store, and handles P2025 / missing seller storefront", async () => {
      const h = makeHarness();
      for (let i = 1; i <= 3; i++) {
        const res = await h.handler.POST(
          postOrderRequest({
            storefrontId: "sf_1",
            items: [{ productId: "prod_1", quantity: i }],
            idempotencyKey: `idem_page_${i}`,
          })
        );
        expect(res.status).toBe(201);
      }

      const page1 = await h.handler.GET(
        new Request("http://localhost/api/v1/orders?role=customer&limit=2")
      );
      expect(page1.status).toBe(200);
      expect(page1.headers.get("Cache-Control")).toBe(
        NO_STORE_HEADERS["Cache-Control"]
      );
      const body1 = await page1.json();
      expect(body1.orders).toHaveLength(2);
      expect(body1.nextCursor).toBe("ord_2");
      expect(body1.orders[0].viewerRole).toBe("CUSTOMER");

      const page2 = await h.handler.GET(
        new Request(
          `http://localhost/api/v1/orders?role=customer&limit=2&cursor=${body1.nextCursor}`
        )
      );
      expect(page2.status).toBe(200);
      const body2 = await page2.json();
      expect(body2.orders).toHaveLength(1);
      expect(body2.nextCursor).toBeNull();

      // Seller with no storefront gets empty list
      const noStoreSellerHandler = createOrdersHandler({
        listDeps: {
          ...h.listDeps,
          findSellerStorefrontId: async () => null,
        },
        createDeps: h.createDeps,
      });
      const emptySellerRes = await noStoreSellerHandler.GET(
        new Request("http://localhost/api/v1/orders?role=seller")
      );
      expect(emptySellerRes.status).toBe(200);
      expect(emptySellerRes.headers.get("Cache-Control")).toBe(
        "private, no-store"
      );
      expect(await emptySellerRes.json()).toEqual({
        orders: [],
        nextCursor: null,
      });

      // P2025 invalid cursor returns 200 empty with no-store
      const p2025Handler = createOrdersHandler({
        listDeps: {
          ...h.listDeps,
          findOrdersPage: async () => {
            const err = new Error("Record not found") as Error & { code: string };
            err.code = "P2025";
            throw err;
          },
        },
        createDeps: h.createDeps,
      });
      const p2025Res = await p2025Handler.GET(
        new Request("http://localhost/api/v1/orders?cursor=bad_cursor")
      );
      expect(p2025Res.status).toBe(200);
      expect(p2025Res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await p2025Res.json()).toEqual({ orders: [], nextCursor: null });

      // Unauthenticated GET also preserves Cache-Control: private, no-store
      const unauthHarness = makeHarness({ authUser: null });
      const unauthRes = await unauthHarness.handler.GET(
        new Request("http://localhost/api/v1/orders")
      );
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("Cache-Control")).toBe("private, no-store");
    });
  });

  describe("5. buildSellerOrderAlertMessage (D4-07) & static route/Prisma SQL audit", () => {
    it("lists <=5 items directly and summarizes >5 items while staying <= 1400 chars and stripping invisible Unicode", () => {
      const fiveItemsMsg = buildSellerOrderAlertMessage({
        orderNumber: 7,
        customerName: "Asha\u200B\u202EDevi",
        customerPhone: "+919811112222",
        totalPaise: 12550,
        items: Array.from({ length: 5 }, (_, idx) => ({
          title: `Item ${idx + 1}`,
          quantity: idx + 1,
        })),
        notes: "Ring doorbell",
        dashboardUrl: "https://udyamsaheli.in/seller/orders/ord_7",
      });
      expect(fiveItemsMsg).toContain("New Order #0007 from AshaDevi (pickup: +919811112222)");
      expect(fiveItemsMsg).toContain("Total: ₹125.50");
      expect(fiveItemsMsg).not.toContain("more items (see dashboard)");
      expect(fiveItemsMsg).not.toMatch(/[\u200B\u202E]/);

      const eightItemsMsg = buildSellerOrderAlertMessage({
        orderNumber: 42,
        customerName: "R".repeat(80),
        customerPhone: "+919811112222",
        totalPaise: 999900,
        items: Array.from({ length: 8 }, (_, idx) => ({
          title: `Long Handmade Product Title ${idx + 1} `.repeat(20),
          quantity: 2,
        })),
        notes: "Very long note ".repeat(40),
        dashboardUrl: `https://udyamsaheli.in/seller/orders/${"a".repeat(300)}`,
      });
      expect(eightItemsMsg.length).toBeLessThanOrEqual(WHATSAPP_ALERT_MAX_LENGTH);
      expect(eightItemsMsg).toContain("... +3 more items (see dashboard)");
    });

    it("preserves UTF-16 surrogate pairs across odd/even cutoffs when truncating emoji-heavy fields", () => {
      const loneSurrogateRegex =
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/;

      // 1. customerName (cap 60 -> cutoff 57, odd) & item title (cap 80 -> cutoff 77, odd)
      const nameAndTitleMsg = buildSellerOrderAlertMessage({
        orderNumber: 11,
        customerName: "😀".repeat(35),
        customerPhone: "+919811112222",
        totalPaise: 10000,
        items: [{ title: "🎉".repeat(45), quantity: 1 }],
        notes: null,
        dashboardUrl: "https://udyamsaheli.in/seller/orders/ord_11",
      });
      expect(nameAndTitleMsg.length).toBeLessThanOrEqual(
        WHATSAPP_ALERT_MAX_LENGTH
      );
      expect(nameAndTitleMsg.isWellFormed()).toBe(true);
      expect(nameAndTitleMsg).not.toMatch(loneSurrogateRegex);
      expect(nameAndTitleMsg).toContain(`from ${"😀".repeat(28)}... (`);
      expect(nameAndTitleMsg).toContain(`- ${"🎉".repeat(38)}... x1`);

      // 2. notes truncation (baseBody.length = 118 even -> maxNoteChars = 1274, cutoff 1271 odd)
      const notesMsg = buildSellerOrderAlertMessage({
        orderNumber: 3,
        customerName: "Ashaa",
        customerPhone: "+919811112222",
        totalPaise: 10000,
        items: [{ title: "Item", quantity: 1 }],
        notes: "🥭".repeat(700),
        dashboardUrl: "https://udyamsaheli.in/seller/orders/ord_3",
      });
      expect(notesMsg.length).toBeLessThanOrEqual(WHATSAPP_ALERT_MAX_LENGTH);
      expect(notesMsg.isWellFormed()).toBe(true);
      expect(notesMsg).not.toMatch(loneSurrogateRegex);
      expect(notesMsg).toContain("Notes: ");
      expect(notesMsg).toContain("...");

      // 3. dashboardUrl truncation (37-char odd prefix + 700 emojis -> targetUrlLen 1325, cutoff 1322 even)
      const urlMsg = buildSellerOrderAlertMessage({
        orderNumber: 4,
        customerName: "Asha",
        customerPhone: "+919811112222",
        totalPaise: 10000,
        items: [{ title: "Item", quantity: 1 }],
        notes: null,
        dashboardUrl:
          "https://udyamsaheli.in/seller/orders/" + "😀".repeat(700),
      });
      expect(urlMsg.length).toBeLessThanOrEqual(WHATSAPP_ALERT_MAX_LENGTH);
      expect(urlMsg.isWellFormed()).toBe(true);
      expect(urlMsg).not.toMatch(loneSurrogateRegex);
      expect(urlMsg).toContain("Manage: https://udyamsaheli.in/seller/orders/");
      expect(urlMsg).toContain("...");

      // 4. >1400 overflow fallback: titleCap 80->40->20 (cutoffs 37, 17 odd) & customerName cap 25 (cutoff 22 even on odd-prefixed name)
      const fallbackMsg = buildSellerOrderAlertMessage({
        orderNumber: 6,
        customerName: "A" + "😀".repeat(35),
        customerPhone: "+919811112222",
        totalPaise: 10000,
        items: Array.from({ length: 6 }, () => ({
          title: "🎉".repeat(45),
          quantity: 1,
        })),
        notes: "B" + "🥭".repeat(100),
        dashboardUrl:
          "https://udyamsaheli.in/seller/orders/" + "x".repeat(1300),
      });
      expect(fallbackMsg.length).toBeLessThanOrEqual(WHATSAPP_ALERT_MAX_LENGTH);
      expect(fallbackMsg.isWellFormed()).toBe(true);
      expect(fallbackMsg).not.toMatch(loneSurrogateRegex);
      expect(fallbackMsg).toContain(`from A${"😀".repeat(10)}... (`);
      expect(fallbackMsg).toContain(`- ${"🎉".repeat(8)}... x1`);
      expect(fallbackMsg).toContain("... +1 more items (see dashboard)");

      // 5. Variation-selector ("\uFE0F") & ZWJ ("\u200D") inputs stay well-formed across truncation
      const vsAndZwjMsg = buildSellerOrderAlertMessage({
        orderNumber: 12,
        customerName: "👩‍👩‍👧‍👦".repeat(15),
        customerPhone: "+919811112222",
        totalPaise: 25000,
        items: Array.from({ length: 6 }, () => ({
          title: "🛍️".repeat(35),
          quantity: 1,
        })),
        notes: "🛍️".repeat(500),
        dashboardUrl:
          "https://udyamsaheli.in/seller/orders/" + "x".repeat(1300),
      });
      expect(vsAndZwjMsg.length).toBeLessThanOrEqual(
        WHATSAPP_ALERT_MAX_LENGTH
      );
      expect(vsAndZwjMsg.isWellFormed()).toBe(true);
      expect(vsAndZwjMsg).not.toMatch(loneSurrogateRegex);
    });

    it("statically wires after(), advisory lock, orderCounter atomic increment, and ORDER_DTO_SELECT", () => {
      const ordersRoute = readWorkspaceFile("src/app/api/v1/orders/route.ts");
      expect(ordersRoute).toContain('import { after } from "next/server"');
      expect(ordersRoute).toContain("scheduleAfter: after");
      expect(ordersRoute).toContain("notifySellerOfOrder");
      expect(ordersRoute).not.toContain("createPrismaNotificationSendDeps");

      const ordersService = readWorkspaceFile("src/lib/orders-service.ts");
      expect(ordersService).toContain("pg_advisory_xact_lock");
      expect(ordersService).toContain("orderCounter: { increment: 1 }");
      expect(ordersService).toContain("ORDER_DTO_SELECT");
    });
  });
});
