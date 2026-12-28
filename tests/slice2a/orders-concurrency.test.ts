import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createOrdersHandler } from "@/app/api/v1/orders/handler";
import { createOrderAcceptHandler } from "@/app/api/v1/orders/[id]/accept/handler";
import { createOrderCancelHandler } from "@/app/api/v1/orders/[id]/cancel/handler";
import { createOrderCompleteHandler } from "@/app/api/v1/orders/[id]/complete/handler";
import { createOrderMarkPaidHandler } from "@/app/api/v1/orders/[id]/mark-paid/handler";
import { createOrderReadyHandler } from "@/app/api/v1/orders/[id]/ready/handler";
import { ORDER_CAPS, canTransitionOrderStatus } from "@/lib/domain";
import type { OrderDtoInput } from "@/lib/order-dto";
import {
  type AcceptOrderDeps,
  type CancelOrderDeps,
  type CheckoutExistingOrderRecord,
  type CheckoutTx,
  type CompleteOrderDeps,
  type CreateOrderDeps,
  type MarkOrderPaidDeps,
  type ReadyOrderDeps,
} from "@/lib/orders-service";

const ROOT = process.cwd();

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 4));
}

function makeOrderRecord(
  overrides: Partial<OrderDtoInput> = {}
): OrderDtoInput {
  return {
    id: "ord_1",
    storefrontId: "sf_1",
    customerId: "cust_1",
    orderNumber: 1,
    orderType: "STANDARD",
    fulfillmentType: "PICKUP",
    customerName: "Asha Devi",
    customerPhone: "+919811112222",
    preferredPickupTime: null,
    notes: "",
    paymentPolicySnapshot: "ADVANCE_PERCENT",
    advancePercentSnapshot: 30,
    totalPaise: 50000,
    upfrontPaise: 15000,
    remainingPaise: 35000,
    paymentStatus: "UNPAID",
    status: "PENDING",
    expiresAt: new Date(Date.now() + 24 * 3_600_000),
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
      landmark: "Near Central Park",
      fullAddress: "Flat 402, Shanti Residency",
      whatsappNumber: "+919876543210",
      upiId: "meera@okaxis",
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
    ...overrides,
  };
}

function makeLockManager() {
  const queues = new Map<string, Promise<void>>();
  return async function withAdvisoryLock<T>(
    key: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const prev = queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    queues.set(key, prev.then(() => current));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

function makeConcurrentCheckoutHarness(options?: {
  userRateLimit?: number;
  storeRateLimit?: number;
}) {
  const withLock = makeLockManager();
  const orders: OrderDtoInput[] = [];
  const ordersByIdem = new Map<string, CheckoutExistingOrderRecord>();
  const rateCounts = new Map<string, number>();
  let orderCounter = 0;

  const storefronts = new Map(
    ["sf_1", "sf_2", "sf_3", "sf_4"].map((id) => [
      id,
      {
        id,
        userId: "seller_1",
        slug: `meera-rasoi-${id}`,
        name: `Meera's Rasoi ${id}`,
        isActive: true,
        acceptingOrders: true,
        whatsappVerifiedAt: new Date("2026-01-01T00:00:00Z"),
        whatsappNumber: "+919876543210",
        paymentPolicy: "ADVANCE_PERCENT" as const,
        advancePercent: 25,
      },
    ])
  );

  const makeHandlerForUser = (userId: string, clerkUserId: string) => {
    const createDeps: CreateOrderDeps = {
      getAuthUser: async () => ({
        clerkUserId,
        name: `User ${userId}`,
        verifiedPhone: "+919811112222",
      }),
      upsertUser: async () => ({
        id: userId,
        name: `User ${userId}`,
        loginPhone: "+919811112222",
      }),
      findStorefrontForCheckout: async (id) => storefronts.get(id) ?? null,
      isCustomerBlocked: async () => false,
      findOrderByIdempotencyKey: async (custId, key) =>
        ordersByIdem.get(`${custId}:${key}`) ?? null,
      consumeRateLimit: async ({ key, limit }) => {
        const cap =
          key.startsWith("order_user:") && options?.userRateLimit !== undefined
            ? options.userRateLimit
            : key.startsWith("order_store:") &&
                options?.storeRateLimit !== undefined
              ? options.storeRateLimit
              : limit;
        const count = (rateCounts.get(key) ?? 0) + 1;
        rateCounts.set(key, count);
        return count <= cap;
      },
      runCheckoutTransaction: async (fn) => {
        let lockedKey: string | null = null;
        return fn({
          acquireAdvisoryLock: async (key) => {
            lockedKey = key;
          },
          findStorefrontForCheckout: async (id) => storefronts.get(id) ?? null,
          isCustomerBlocked: async () => false,
          findOrderByIdempotencyKey: async (custId, key) =>
            withLock(lockedKey ?? `idem:${custId}`, async () => {
              return ordersByIdem.get(`${custId}:${key}`) ?? null;
            }),
          countPendingOrdersForCustomerAtStore: async (sfId, custId) =>
            withLock(lockedKey ?? `${sfId}:${custId}`, async () => {
              await yieldTick();
              return orders.filter(
                (o) =>
                  o.storefrontId === sfId &&
                  o.customerId === custId &&
                  o.status === "PENDING"
              ).length;
            }),
          findProductsForCheckout: async () => [
            {
              id: "prod_1",
              title: "Pickle",
              pricePaise: 20000,
              inStock: true,
              isMadeToOrder: false,
              deletedAt: null,
            },
          ],
          incrementStorefrontOrderCounter: async (sfId) =>
            withLock(`counter:${sfId}`, async () => {
              await yieldTick();
              orderCounter += 1;
              return orderCounter;
            }),
          createOrderWithNotification: async (data) =>
            withLock(lockedKey ?? `${data.storefrontId}:${data.customerId}`, async () => {
              const sf = storefronts.get(data.storefrontId)!;
              const order: OrderDtoInput = {
                id: `ord_${data.orderNumber}`,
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
                  id: sf.id,
                  userId: sf.userId,
                  slug: sf.slug,
                  name: sf.name,
                  category: "FOOD_SPICES",
                  locationVisibility: "HOME_BASED",
                  locality: "Malviya Nagar",
                  landmark: "Central Park",
                  fullAddress: "Flat 402",
                  whatsappNumber: sf.whatsappNumber,
                  upiId: "meera@okaxis",
                },
                items: data.items.map((item, i) => ({
                  id: `oi_${data.orderNumber}_${i}`,
                  productId: item.productId,
                  titleSnapshot: item.titleSnapshot,
                  unitPricePaise: item.unitPricePaise,
                  quantity: item.quantity,
                })),
              };
              orders.push(order);
              ordersByIdem.set(`${data.customerId}:${data.idempotencyKey}`, {
                ...order,
                payloadHash: data.payloadHash,
              });
              return { order, notificationId: `notif_${data.orderNumber}` };
            }),
        } satisfies CheckoutTx);
      },
    };

    return createOrdersHandler({
      listDeps: {
        getAuthUser: async () => ({
          clerkUserId,
          name: `User ${userId}`,
          verifiedPhone: "+919811112222",
        }),
        upsertUser: async () => ({ id: userId }),
        findSellerStorefrontId: async () => null,
        findOrdersPage: async () => [],
      },
      createDeps,
    });
  };

  return { makeHandlerForUser, orders, ordersByIdem, getOrderCounter: () => orderCounter };
}

function makeOrderCasHarness(initial: OrderDtoInput) {
  let state = { ...initial };
  let casLock = Promise.resolve();
  const revalidateStore = vi.fn();

  const runCas = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = casLock;
    let release!: () => void;
    casLock = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      await yieldTick();
      return await fn();
    } finally {
      release();
    }
  };

  const makeActorDeps = (
    actor: { id: string; clerkUserId: string; name: string },
    nowDate = new Date()
  ) => {
    const base = {
      getAuthUser: async () => ({
        clerkUserId: actor.clerkUserId,
        name: actor.name,
        verifiedPhone: "+919876543210",
      }),
      upsertUser: async () => ({ id: actor.id }),
      findOrderDisambiguation: async (orderId: string) =>
        orderId === state.id
          ? {
              id: state.id,
              customerId: state.customerId,
              status: state.status,
              expiresAt: state.expiresAt,
              storefront: {
                userId: state.storefront.userId,
                isActive: true,
              },
            }
          : null,
      now: () => nowDate,
    };

    const acceptDeps: AcceptOrderDeps = {
      ...base,
      casAcceptOrder: async ({ orderId, sellerUserId, now }) =>
        runCas(async () => {
          if (
            orderId !== state.id ||
            state.storefront.userId !== sellerUserId ||
            state.status !== "PENDING" ||
            new Date(state.expiresAt).getTime() <= now.getTime()
          ) {
            return null;
          }
          state = { ...state, status: "ACCEPTED", acceptedAt: now };
          return state;
        }),
    };

    const readyDeps: ReadyOrderDeps = {
      ...base,
      casReadyOrder: async ({ orderId, sellerUserId, now }) =>
        runCas(async () => {
          if (
            orderId !== state.id ||
            state.storefront.userId !== sellerUserId ||
            state.status !== "ACCEPTED"
          ) {
            return null;
          }
          state = { ...state, status: "READY", readyAt: now };
          return state;
        }),
    };

    const completeDeps: CompleteOrderDeps = {
      ...base,
      revalidateStore,
      casCompleteOrder: async ({ orderId, sellerUserId, now }) =>
        runCas(async () => {
          if (
            orderId !== state.id ||
            state.storefront.userId !== sellerUserId ||
            state.status !== "READY"
          ) {
            return null;
          }
          state = { ...state, status: "COMPLETED", completedAt: now };
          return state;
        }),
    };

    const cancelDeps: CancelOrderDeps = {
      ...base,
      casCancelOrder: async ({
        orderId,
        actor: cancelActor,
        actorUserId,
        now,
        cancelReason,
        refundNote,
      }) =>
        runCas(async () => {
          if (orderId !== state.id) return null;
          if (cancelActor === "CUSTOMER") {
            if (
              state.customerId !== actorUserId ||
              (state.status !== "PENDING" && state.status !== "QUOTED") ||
              (state.status === "PENDING" &&
                new Date(state.expiresAt).getTime() <= now.getTime())
            ) {
              return null;
            }
          } else {
            if (
              state.storefront.userId !== actorUserId ||
              !canTransitionOrderStatus(state.status, "CANCELLED", "SELLER")
            ) {
              return null;
            }
          }
          state = {
            ...state,
            status: "CANCELLED",
            cancelledBy: cancelActor,
            cancelledAt: now,
            cancelReason: cancelReason ?? state.cancelReason,
            refundNote:
              cancelActor === "SELLER" && refundNote !== undefined
                ? refundNote
                : state.refundNote,
          };
          return state;
        }),
    };

    const markPaidDeps: MarkOrderPaidDeps = {
      ...base,
      casMarkOrderPaid: async ({
        orderId,
        sellerUserId,
        paymentStatus,
        refundNote,
      }) =>
        runCas(async () => {
          if (orderId !== state.id || state.storefront.userId !== sellerUserId) {
            return null;
          }
          const allowedForStatus = paymentStatus
            ? ["ACCEPTED", "READY", "COMPLETED"].includes(state.status)
            : ["ACCEPTED", "READY", "COMPLETED", "CANCELLED"].includes(
                state.status
              );
          if (!allowedForStatus) {
            return null;
          }
          state = {
            ...state,
            paymentStatus: paymentStatus ?? state.paymentStatus,
            refundNote: refundNote !== undefined ? refundNote : state.refundNote,
          };
          return state;
        }),
    };

    return {
      accept: createOrderAcceptHandler(acceptDeps),
      ready: createOrderReadyHandler(readyDeps),
      complete: createOrderCompleteHandler(completeDeps),
      cancel: createOrderCancelHandler(cancelDeps),
      markPaid: createOrderMarkPaidHandler(markPaidDeps),
    };
  };

  return {
    makeActorDeps,
    getState: () => state,
    revalidateStore,
  };
}

describe("Slice 2a — Checkout Concurrency, Quotas & CAS Order Lifecycle", () => {
  describe("1. Parallel checkouts, orderNumber uniqueness & quota enforcement (D1-07, D5-04)", () => {
    it("assigns unique sequential orderNumbers 1..20 across 20 parallel customer checkouts", async () => {
      const harness = makeConcurrentCheckoutHarness();

      const responses = await Promise.all(
        Array.from({ length: 20 }, (_, idx) => {
          const h = harness.makeHandlerForUser(
            `cust_${idx + 1}`,
            `clk_${idx + 1}`
          );
          return h.POST(
            new Request("http://localhost/api/v1/orders", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                storefrontId: "sf_1",
                items: [{ productId: "prod_1", quantity: 1 }],
                idempotencyKey: `idem_parallel_${idx + 1}`,
              }),
            })
          );
        })
      );

      expect(responses.every((r) => r.status === 201)).toBe(true);
      const bodies = await Promise.all(responses.map((r) => r.json()));
      const numbers = bodies
        .map((b) => b.order.orderNumber as number)
        .sort((a, b) => a - b);
      expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      expect(harness.getOrderCounter()).toBe(20);
    });

    it("enforces MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE = 3 even under concurrent checkouts", async () => {
      const orders: OrderDtoInput[] = [];
      const txCallLogs: string[][] = [];

      // Note: serialize tx via advisory lock inside handler; run 5 concurrent requests
      let txQueue = Promise.resolve();
      const lockedCreate = createOrdersHandler({
        listDeps: {
          getAuthUser: async () => ({
            clerkUserId: "clk_b",
            name: "Burst",
            verifiedPhone: "+919811112222",
          }),
          upsertUser: async () => ({ id: "cust_burst" }),
          findSellerStorefrontId: async () => null,
          findOrdersPage: async () => [],
        },
        createDeps: {
          getAuthUser: async () => ({
            clerkUserId: "clk_b",
            name: "Burst",
            verifiedPhone: "+919811112222",
          }),
          upsertUser: async () => ({
            id: "cust_burst",
            name: "Burst",
            loginPhone: "+919811112222",
          }),
          findStorefrontForCheckout: async () => ({
            id: "sf_1",
            userId: "seller_1",
            slug: "meera-rasoi",
            name: "Meera's Rasoi",
            isActive: true,
            acceptingOrders: true,
            whatsappVerifiedAt: new Date("2026-01-01T00:00:00Z"),
            whatsappNumber: "+919876543210",
            paymentPolicy: "FULL_ON_PICKUP",
            advancePercent: null,
          }),
          isCustomerBlocked: async () => false,
          findOrderByIdempotencyKey: async () => null,
          consumeRateLimit: async () => true,
          runCheckoutTransaction: async (fn) => {
            const prev = txQueue;
            let release!: () => void;
            txQueue = new Promise<void>((r) => {
              release = r;
            });
            await prev;
            const txLog: string[] = [];
            txCallLogs.push(txLog);
            try {
              return await fn({
                acquireAdvisoryLock: async (lockKey) => {
                  txLog.push(`acquireAdvisoryLock:${lockKey}`);
                },
                findStorefrontForCheckout: async () => ({
                  id: "sf_1",
                  userId: "seller_1",
                  slug: "meera-rasoi",
                  name: "Meera's Rasoi",
                  isActive: true,
                  acceptingOrders: true,
                  whatsappVerifiedAt: new Date("2026-01-01T00:00:00Z"),
                  whatsappNumber: "+919876543210",
                  paymentPolicy: "FULL_ON_PICKUP",
                  advancePercent: null,
                }),
                isCustomerBlocked: async () => false,
                findOrderByIdempotencyKey: async () => null,
                countPendingOrdersForCustomerAtStore: async (sfId, custId) => {
                  txLog.push(
                    `countPendingOrdersForCustomerAtStore:${sfId}:${custId}`
                  );
                  await yieldTick();
                  return orders.filter(
                    (o) =>
                      o.storefrontId === sfId &&
                      o.customerId === custId &&
                      o.status === "PENDING"
                  ).length;
                },
                findProductsForCheckout: async () => [
                  {
                    id: "prod_1",
                    title: "Pickle",
                    pricePaise: 20000,
                    inStock: true,
                    isMadeToOrder: false,
                    deletedAt: null,
                  },
                ],
                incrementStorefrontOrderCounter: async () => orders.length + 1,
                createOrderWithNotification: async (data) => {
                  const order = makeOrderRecord({
                    id: `ord_${data.orderNumber}`,
                    customerId: data.customerId,
                    orderNumber: data.orderNumber,
                  });
                  orders.push(order);
                  return { order, notificationId: `notif_${data.orderNumber}` };
                },
              });
            } finally {
              release();
            }
          },
        },
      });

      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          lockedCreate.POST(
            new Request("http://localhost/api/v1/orders", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                storefrontId: "sf_1",
                items: [{ productId: "prod_1", quantity: 1 }],
                idempotencyKey: `idem_cap_${idx}`,
              }),
            })
          )
        )
      );

      const created = responses.filter((r) => r.status === 201);
      const throttled = responses.filter((r) => r.status === 429);
      expect(created).toHaveLength(
        ORDER_CAPS.MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE
      );
      expect(throttled).toHaveLength(2);
      const errJson = await throttled[0].json();
      expect(errJson.error).toContain("3 pending orders");

      expect(txCallLogs).toHaveLength(5);
      for (const txLog of txCallLogs) {
        const lockIndex = txLog.indexOf("acquireAdvisoryLock:sf_1:cust_burst");
        const countIndex = txLog.indexOf(
          "countPendingOrdersForCustomerAtStore:sf_1:cust_burst"
        );
        expect(lockIndex).toBe(0);
        expect(countIndex).toBeGreaterThan(lockIndex);
        expect(
          txLog.filter((entry) => entry.startsWith("acquireAdvisoryLock:"))
        ).toHaveLength(1);
        expect(
          txLog.filter((entry) =>
            entry.startsWith("countPendingOrdersForCustomerAtStore:")
          )
        ).toHaveLength(1);
      }
    });

    it("enforces MAX_ORDERS_PER_USER_PER_HOUR (10) across stores and MAX_ORDERS_PER_STORE_PER_HOUR (60)", async () => {
      const userHarness = makeConcurrentCheckoutHarness();
      const userH = userHarness.makeHandlerForUser("cust_hourly", "clk_hourly");
      const userStatuses: number[] = [];
      for (let i = 0; i < ORDER_CAPS.MAX_ORDERS_PER_USER_PER_HOUR + 1; i++) {
        // Spread across 4 storefronts (max 3 pending per store) so user hourly cap triggers first
        const storefrontId = `sf_${(i % 4) + 1}`;
        const res = await userH.POST(
          new Request("http://localhost/api/v1/orders", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              storefrontId,
              items: [{ productId: "prod_1", quantity: 1 }],
              idempotencyKey: `idem_user_hr_${i}`,
            }),
          })
        );
        userStatuses.push(res.status);
      }
      expect(userStatuses.slice(0, 10).every((s) => s === 201)).toBe(true);
      expect(userStatuses[10]).toBe(429);

      const storeHarness = makeConcurrentCheckoutHarness();
      const storeStatuses: number[] = [];
      for (let i = 0; i < ORDER_CAPS.MAX_ORDERS_PER_STORE_PER_HOUR + 1; i++) {
        const h = storeHarness.makeHandlerForUser(`cust_s_${i}`, `clk_s_${i}`);
        const res = await h.POST(
          new Request("http://localhost/api/v1/orders", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              storefrontId: "sf_1",
              items: [{ productId: "prod_1", quantity: 1 }],
              idempotencyKey: `idem_store_hr_${i}`,
            }),
          })
        );
        storeStatuses.push(res.status);
      }
      expect(storeStatuses.slice(0, 60).every((s) => s === 201)).toBe(true);
      expect(storeStatuses[60]).toBe(429);
    });

    it("resolves concurrent same-key checkouts cleanly (201 + 200 replay, single order created) even on P2002 race", async () => {
      const ordersCreated: OrderDtoInput[] = [];
      const storedByIdem = new Map<string, CheckoutExistingOrderRecord>();
      let txEntered = 0;

      const makeRaceHandler = () =>
        createOrdersHandler({
          listDeps: {
            getAuthUser: async () => ({
              clerkUserId: "clk_race",
              name: "Race Cust",
              verifiedPhone: "+919811112222",
            }),
            upsertUser: async () => ({ id: "cust_race" }),
            findSellerStorefrontId: async () => null,
            findOrdersPage: async () => [],
          },
          createDeps: {
            getAuthUser: async () => ({
              clerkUserId: "clk_race",
              name: "Race Cust",
              verifiedPhone: "+919811112222",
            }),
            upsertUser: async () => ({
              id: "cust_race",
              name: "Race Cust",
              loginPhone: "+919811112222",
            }),
            findStorefrontForCheckout: async () => ({
              id: "sf_1",
              userId: "seller_1",
              slug: "meera-rasoi",
              name: "Meera's Rasoi",
              isActive: true,
              acceptingOrders: true,
              whatsappVerifiedAt: new Date("2026-01-01T00:00:00Z"),
              whatsappNumber: "+919876543210",
              paymentPolicy: "FULL_ON_PICKUP",
              advancePercent: null,
            }),
            isCustomerBlocked: async () => false,
            findOrderByIdempotencyKey: async (custId, key) =>
              storedByIdem.get(`${custId}:${key}`) ?? null,
            consumeRateLimit: async () => true,
            runCheckoutTransaction: async (fn) => {
              txEntered += 1;
              const entry = txEntered;
              if (entry === 2) {
                await yieldTick();
                const err = new Error("Unique constraint failed") as Error & {
                  code: string;
                };
                err.code = "P2002";
                throw err;
              }
              return fn({
                acquireAdvisoryLock: async () => undefined,
                findStorefrontForCheckout: async () => ({
                  id: "sf_1",
                  userId: "seller_1",
                  slug: "meera-rasoi",
                  name: "Meera's Rasoi",
                  isActive: true,
                  acceptingOrders: true,
                  whatsappVerifiedAt: new Date("2026-01-01T00:00:00Z"),
                  whatsappNumber: "+919876543210",
                  paymentPolicy: "FULL_ON_PICKUP",
                  advancePercent: null,
                }),
                isCustomerBlocked: async () => false,
                findOrderByIdempotencyKey: async () => null,
                countPendingOrdersForCustomerAtStore: async () => 0,
                findProductsForCheckout: async () => [
                  {
                    id: "prod_1",
                    title: "Pickle",
                    pricePaise: 20000,
                    inStock: true,
                    isMadeToOrder: false,
                    deletedAt: null,
                  },
                ],
                incrementStorefrontOrderCounter: async () => 1,
                createOrderWithNotification: async (data) => {
                  const order = makeOrderRecord({
                    id: "ord_race_1",
                    customerId: data.customerId,
                    orderNumber: data.orderNumber,
                  });
                  ordersCreated.push(order);
                  storedByIdem.set(`${data.customerId}:${data.idempotencyKey}`, {
                    ...order,
                    payloadHash: data.payloadHash,
                  });
                  return { order, notificationId: "notif_race_1" };
                },
              });
            },
          },
        });

      const h1 = makeRaceHandler();
      const h2 = makeRaceHandler();
      const payload = {
        storefrontId: "sf_1",
        items: [{ productId: "prod_1", quantity: 1 }],
        idempotencyKey: "idem_concurrent_race",
      };

      const [r1, r2] = await Promise.all([
        h1.POST(
          new Request("http://localhost/api/v1/orders", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          })
        ),
        h2.POST(
          new Request("http://localhost/api/v1/orders", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          })
        ),
      ]);

      expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 201]);
      expect(ordersCreated).toHaveLength(1);
      const b1 = await r1.json();
      const b2 = await r2.json();
      expect(b1.order.id).toBe("ord_race_1");
      expect(b2.order.id).toBe("ord_race_1");
    });
  });

  describe("2. CAS transition races (409 vs 410), mark-paid & D3-07 cache revalidation", () => {
    it("allows exactly one winner when seller accept races customer cancel before expiry", async () => {
      const cas = makeOrderCasHarness(makeOrderRecord());
      const seller = cas.makeActorDeps({
        id: "seller_1",
        clerkUserId: "clk_s",
        name: "Meera",
      });
      const customer = cas.makeActorDeps({
        id: "cust_1",
        clerkUserId: "clk_c",
        name: "Asha",
      });

      const [acceptRes, cancelRes] = await Promise.all([
        seller.accept.POST(
          new Request("http://localhost/api/v1/orders/ord_1/accept", {
            method: "POST",
          }),
          "ord_1"
        ),
        customer.cancel.POST(
          new Request("http://localhost/api/v1/orders/ord_1/cancel", {
            method: "POST",
            body: JSON.stringify({ cancelReason: "Changed mind" }),
          }),
          "ord_1"
        ),
      ]);

      const statuses = [acceptRes.status, cancelRes.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
      expect(["ACCEPTED", "CANCELLED"]).toContain(cas.getState().status);
    });

    it("returns 410 Gone for both seller accept and customer cancel when PENDING order is expired", async () => {
      const expiredTime = new Date("2026-06-01T12:00:00Z");
      const cas = makeOrderCasHarness(
        makeOrderRecord({
          status: "PENDING",
          expiresAt: new Date("2026-06-01T11:59:59Z"),
        })
      );
      const seller = cas.makeActorDeps(
        { id: "seller_1", clerkUserId: "clk_s", name: "Meera" },
        expiredTime
      );
      const customer = cas.makeActorDeps(
        { id: "cust_1", clerkUserId: "clk_c", name: "Asha" },
        expiredTime
      );

      const acceptRes = await seller.accept.POST(
        new Request("http://localhost/api/v1/orders/ord_1/accept", {
          method: "POST",
        }),
        "ord_1"
      );
      expect(acceptRes.status).toBe(410);
      expect((await acceptRes.json()).error).toBe("Order has expired");

      const cancelRes = await customer.cancel.POST(
        new Request("http://localhost/api/v1/orders/ord_1/cancel", {
          method: "POST",
        }),
        "ord_1"
      );
      expect(cancelRes.status).toBe(410);
      expect((await cancelRes.json()).error).toBe("Order has expired");

      // Seller CAN still cancel expired PENDING? No — seller cancel has no expiresAt guard unless already cancelled;
      // Wait: customer cannot cancel expired PENDING (410), seller can cancel PENDING before sweep.
      const sellerCancelRes = await seller.cancel.POST(
        new Request("http://localhost/api/v1/orders/ord_1/cancel", {
          method: "POST",
          body: JSON.stringify({ cancelReason: "Expired cleanup" }),
        }),
        "ord_1"
      );
      expect(sellerCancelRes.status).toBe(200);
    });

    it("walks PENDING -> ACCEPTED -> READY -> COMPLETED, calls revalidateStore once on complete, and blocks terminal transitions", async () => {
      const cas = makeOrderCasHarness(makeOrderRecord());
      const seller = cas.makeActorDeps({
        id: "seller_1",
        clerkUserId: "clk_s",
        name: "Meera",
      });
      const customer = cas.makeActorDeps({
        id: "cust_1",
        clerkUserId: "clk_c",
        name: "Asha",
      });

      // Cannot skip straight to READY or COMPLETED
      const prematureReady = await seller.ready.POST(
        new Request("http://localhost/api/v1/orders/ord_1/ready", {
          method: "POST",
        }),
        "ord_1"
      );
      expect(prematureReady.status).toBe(409);

      const acceptRes = await seller.accept.POST(
        new Request("http://localhost/api/v1/orders/ord_1/accept", {
          method: "POST",
        }),
        "ord_1"
      );
      expect(acceptRes.status).toBe(200);

      // Customer cannot cancel ACCEPTED order -> 409; cannot set refundNote -> 403
      const custCancelAccepted = await customer.cancel.POST(
        new Request("http://localhost/api/v1/orders/ord_1/cancel", {
          method: "POST",
        }),
        "ord_1"
      );
      expect(custCancelAccepted.status).toBe(409);

      const custRefundNote = await customer.cancel.POST(
        new Request("http://localhost/api/v1/orders/ord_1/cancel", {
          method: "POST",
          body: JSON.stringify({ refundNote: "hack" }),
        }),
        "ord_1"
      );
      expect(custRefundNote.status).toBe(403);

      const readyRes = await seller.ready.POST(
        new Request("http://localhost/api/v1/orders/ord_1/ready", {
          method: "POST",
        }),
        "ord_1"
      );
      expect(readyRes.status).toBe(200);
      expect(cas.revalidateStore).not.toHaveBeenCalled();

      const completeRes = await seller.complete.POST(
        new Request("http://localhost/api/v1/orders/ord_1/complete", {
          method: "POST",
        }),
        "ord_1"
      );
      expect(completeRes.status).toBe(200);
      expect(cas.revalidateStore).toHaveBeenCalledTimes(1);
      expect(cas.revalidateStore).toHaveBeenCalledWith("meera-rasoi");

      // Terminal COMPLETED rejects accept/ready/complete/cancel with 409
      const postCompleteCancel = await seller.cancel.POST(
        new Request("http://localhost/api/v1/orders/ord_1/cancel", {
          method: "POST",
        }),
        "ord_1"
      );
      expect(postCompleteCancel.status).toBe(409);
    });

    it("handles seller cancel vs complete race on READY and enforces mark-paid rules", async () => {
      const cas = makeOrderCasHarness(
        makeOrderRecord({
          status: "READY",
          acceptedAt: new Date(),
          readyAt: new Date(),
        })
      );
      const seller = cas.makeActorDeps({
        id: "seller_1",
        clerkUserId: "clk_s",
        name: "Meera",
      });
      const customer = cas.makeActorDeps({
        id: "cust_1",
        clerkUserId: "clk_c",
        name: "Asha",
      });

      // Mark advance paid while READY
      const paidRes = await seller.markPaid.POST(
        new Request("http://localhost/api/v1/orders/ord_1/mark-paid", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ paymentStatus: "ADVANCE_PAID" }),
        }),
        "ord_1"
      );
      expect(paidRes.status).toBe(200);
      expect((await paidRes.json()).order.paymentStatus).toBe("ADVANCE_PAID");

      // Customer cannot call mark-paid -> 403
      const custPaid = await customer.markPaid.POST(
        new Request("http://localhost/api/v1/orders/ord_1/mark-paid", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ paymentStatus: "PAID" }),
        }),
        "ord_1"
      );
      expect(custPaid.status).toBe(403);

      // Empty mark-paid payload -> 400
      const emptyPaid = await seller.markPaid.POST(
        new Request("http://localhost/api/v1/orders/ord_1/mark-paid", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        }),
        "ord_1"
      );
      expect(emptyPaid.status).toBe(400);

      // Parallel complete vs seller cancel on READY -> strictly one wins 200, other gets 409
      const [completeRes, cancelRes] = await Promise.all([
        seller.complete.POST(
          new Request("http://localhost/api/v1/orders/ord_1/complete", {
            method: "POST",
          }),
          "ord_1"
        ),
        seller.cancel.POST(
          new Request("http://localhost/api/v1/orders/ord_1/cancel", {
            method: "POST",
            body: JSON.stringify({
              cancelReason: "Out of spice",
              refundNote: "Refunded via UPI",
            }),
          }),
          "ord_1"
        ),
      ]);
      expect(
        [completeRes.status, cancelRes.status].sort((a, b) => a - b)
      ).toEqual([200, 409]);
    });

    it("verifies complete/route.ts uses revalidateTag(store-${slug}, { expire: 0 }) and revalidatePath (D3-07)", () => {
      const completeRoute = fs.readFileSync(
        path.join(ROOT, "src/app/api/v1/orders/[id]/complete/route.ts"),
        "utf8"
      );
      expect(completeRoute).toContain("revalidateTag(`store-${slug}`, { expire: 0 })");
      expect(completeRoute).toContain("revalidatePath(`/store/${slug}`)");
      expect(completeRoute).not.toContain("updateTag");
    });
  });
});
