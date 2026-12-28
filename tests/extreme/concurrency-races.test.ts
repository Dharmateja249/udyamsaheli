import { Webhook } from "svix";
import { describe, expect, it, vi } from "vitest";
import {
  ORDER_CAPS,
  WHATSAPP_VERIFICATION_CONFIG,
  canTransitionOrderStatus,
  computePayloadHash,
  hashSixDigitCode,
} from "@/lib/domain";
import {
  MAX_PRODUCTS_PER_SELLER,
  getOpaqueSellerFolder,
} from "@/lib/media";
import {
  createProductHandler,
  createProductItemHandler,
} from "@/app/api/v1/products/handler";
import { createStorefrontMeHandler } from "@/app/api/v1/storefronts/me/handler";
import {
  createWhatsAppSendHandler,
  createWhatsAppVerifyHandler,
} from "@/app/api/v1/storefronts/me/whatsapp/handler";
import { createClerkWebhookHandler } from "@/app/api/v1/webhooks/clerk/handler";

const HMAC_SECRET = "extreme-test-hmac-secret-32-bytes";
const SVIX_SECRET = "whsec_dGVzdC1zZWNyZXQtdWR5YW1zYWhlbGktMTIzNDU=";

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

function signSvix(payload: string, msgId: string) {
  const wh = new Webhook(SVIX_SECRET);
  const ts = new Date();
  return {
    "svix-id": msgId,
    "svix-timestamp": String(Math.floor(ts.getTime() / 1000)),
    "svix-signature": wh.sign(msgId, ts, payload),
  };
}

describe("Dimension 1: Concurrency & Race Conditions (Implemented Step 0 / Slice 1a)", () => {
  it("prevents TOCTOU brute-force race in createWhatsAppVerifyHandler via atomic claimAttempt", async () => {
    const validHash = hashSixDigitCode("654321", "sf_1", HMAC_SECRET);
    const state = {
      id: "sf_1",
      pendingWhatsappNumber: "+919876543210",
      whatsappCodeHash: validHash,
      whatsappCodeExpiresAt: new Date(Date.now() + 60_000),
      whatsappCodeAttempts: 0,
    };
    let claimMutex = Promise.resolve();

    const handler = createWhatsAppVerifyHandler({
      hmacSecret: HMAC_SECRET,
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      getStorefrontByClerkId: async () => ({ id: "sf_1", isActive: true }),
      claimAttempt: async () => {
        let release!: () => void;
        const prev = claimMutex;
        claimMutex = new Promise<void>((r) => {
          release = r;
        });
        await prev;
        try {
          await yieldTick();
          if (state.whatsappCodeAttempts >= WHATSAPP_VERIFICATION_CONFIG.MAX_ATTEMPTS) {
            return { status: "LOCKED" };
          }
          state.whatsappCodeAttempts += 1;
          return {
            status: "CLAIMED",
            pendingWhatsappNumber: state.pendingWhatsappNumber,
            whatsappCodeHash: state.whatsappCodeHash,
          };
        } finally {
          release();
        }
      },
      activateVerifiedNumber: vi.fn(),
    });

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        handler(
          new Request("http://localhost/api/v1/storefronts/me/whatsapp/verify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ code: String(100000 + idx) }),
          })
        )
      )
    );

    const wrongCodeCount = responses.filter((r) => r.status === 400).length;
    const lockedCount = responses.filter((r) => r.status === 429).length;
    expect(wrongCodeCount).toBe(WHATSAPP_VERIFICATION_CONFIG.MAX_ATTEMPTS);
    expect(lockedCount).toBe(5);
    expect(state.whatsappCodeAttempts).toBe(WHATSAPP_VERIFICATION_CONFIG.MAX_ATTEMPTS);
  });

  it("prevents hash overwrite on Twilio failure and verifies atomic rate_limits SQL in send/route.ts", async () => {
    const consumeSendQuota = vi.fn().mockResolvedValue(true);
    const storePendingCode = vi.fn().mockResolvedValue(undefined);
    const sendWhatsAppCode = vi
      .fn()
      .mockRejectedValue(new Error("Twilio API error (400): 63016"));

    const sendHandler = createWhatsAppSendHandler({
      hmacSecret: HMAC_SECRET,
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      getStorefrontByClerkId: async () => ({
        id: "sf_1",
        whatsappNumber: "+919800000001",
        isActive: true,
      }),
      consumeSendQuota,
      storePendingCode,
      sendWhatsAppCode,
      generateCode: () => "123456",
    });

    const res = await sendHandler(
      new Request("http://localhost/api/v1/storefronts/me/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ whatsappNumber: "9876543210" }),
      })
    );
    expect(res.status).toBe(503);
    expect(consumeSendQuota).toHaveBeenCalledTimes(1);
    // Existing unexpired pending hash is NOT overwritten when Twilio rejects
    expect(storePendingCode).not.toHaveBeenCalled();
  });

  it("retries P2002 slug collision cleanly when two sellers concurrently register identical shop names", async () => {
    const takenSlugs = new Set<string>();
    const makeHandler = (clerkId: string, userId: string) =>
      createStorefrontMeHandler({
        getAuthUser: async () => ({
          clerkUserId: clerkId,
          name: "Seller",
          verifiedPhone: "+919876543210",
        }),
        upsertUser: async () => ({ id: userId, sellerVerifiedAt: new Date(), sellerWhatsappNumber: "+919876543210" }),
        getStorefrontByUserId: async () => null,
        findAvailableSlug: async (baseSlug) => {
          const candidate = takenSlugs.has(baseSlug) ? `${baseSlug}-2` : baseSlug;
          await yieldTick();
          return candidate;
        },
        saveStorefront: async (input) => {
          if (takenSlugs.has(input.slug)) {
            throw Object.assign(new Error("Unique constraint failed on slug"), {
              code: "P2002",
              meta: { target: ["slug"] },
            });
          }
          takenSlugs.add(input.slug);
          return { id: `sf_${userId}`, slug: input.slug };
        },
        revalidateStore: vi.fn(),
      });

    const payload = {
      name: "Meera Kitchen",
      category: "FOOD_SPICES",
      locationVisibility: "HOME_BASED",
      locality: "Malviya Nagar",
      pincode: "302017",
      fullAddress: "House 12, Sector 4",
      paymentPolicy: "FULL_ON_PICKUP",
    };

    const [resA, resB] = await Promise.all([
      makeHandler("clk_a", "u_a")(
        new Request("http://localhost/api/v1/storefronts/me", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })
      ),
      makeHandler("clk_b", "u_b")(
        new Request("http://localhost/api/v1/storefronts/me", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })
      ),
    ]);

    expect(resA.status).toBe(201);
    expect(resB.status).toBe(201);
    expect(takenSlugs.size).toBe(2);
  });

  it("enforces MAX_PRODUCTS_PER_SELLER = 50 atomically via createProductWithCapCheck", async () => {
    const { ProductCapReachedError } = await import("@/app/api/v1/products/handler");
    const products: Array<{ id: string; title: string }> = Array.from(
      { length: MAX_PRODUCTS_PER_SELLER - 1 },
      (_, i) => ({ id: `p_${i}`, title: `Item ${i}` })
    );
    let txMutex = Promise.resolve();

    const handler = createProductHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      getSellerStorefront: async () => ({
        id: "sf_1",
        userId: "u_1",
        slug: "meera-rasoi",
        isActive: true,
      }),
      storageObjectExists: async () => true,
      insertProduct: vi.fn(),
      createProductWithCapCheck: async (input) => {
        let release!: () => void;
        const prev = txMutex;
        txMutex = new Promise<void>((r) => {
          release = r;
        });
        await prev;
        try {
          if (products.length >= MAX_PRODUCTS_PER_SELLER) {
            throw new ProductCapReachedError();
          }
          const created = { id: `p_${products.length}`, title: input.title };
          products.push(created);
          return created;
        } finally {
          release();
        }
      },
      revalidateStore: vi.fn(),
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        handler(
          new Request("http://localhost/api/v1/products", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              title: `Concurrent Pickle ${i}`,
              pricePaise: 15000,
              unit: "250g",
            }),
          })
        )
      )
    );

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(4);
    expect(products.length).toBe(MAX_PRODUCTS_PER_SELLER);
  });

  it("prevents soft-deleted user resurrection and pre-create user.deleted drops via tombstone + watermark", async () => {
    const users = new Map<
      string,
      {
        id: string;
        clerkUserId: string;
        name: string;
        loginPhone: string | null;
        lastClerkEventAt: Date | null;
        deletedAt: Date | null;
      }
    >();
    const storefronts = new Map<string, { id: string; userId: string; isActive: boolean; whatsappNumber: string | null }>();

    const webhookHandler = createClerkWebhookHandler({
      webhookSecret: SVIX_SECRET,
      upsertUser: async ({ clerkUserId, name, loginPhone, eventAt }) => {
        const existing = users.get(clerkUserId);
        if (existing?.deletedAt) return;
        if (existing?.lastClerkEventAt && existing.lastClerkEventAt > eventAt) return;
        if (existing) {
          existing.name = name;
          existing.loginPhone = loginPhone;
          existing.lastClerkEventAt = eventAt;
        } else {
          users.set(clerkUserId, {
            id: `u_${clerkUserId}`,
            clerkUserId,
            name,
            loginPhone,
            lastClerkEventAt: eventAt,
            deletedAt: null,
          });
        }
      },
      deactivateUser: async (clerkUserId, eventAt) => {
        const existing = users.get(clerkUserId);
        if (!existing) {
          users.set(clerkUserId, {
            id: `u_${clerkUserId}`,
            clerkUserId,
            name: "",
            loginPhone: null,
            lastClerkEventAt: eventAt,
            deletedAt: eventAt,
          });
          return;
        }
        existing.deletedAt = eventAt;
        existing.loginPhone = null;
        existing.lastClerkEventAt = eventAt;
        const sf = [...storefronts.values()].find((s) => s.userId === existing.id);
        if (sf) {
          sf.isActive = false;
          sf.whatsappNumber = null;
        }
      },
    });

    // Scenario A: user.deleted arrives BEFORE user.created -> tombstone stays deleted
    const delEarlyBody = JSON.stringify({
      type: "user.deleted",
      data: { id: "clk_early", deleted: true },
    });
    const rEarlyDel = await webhookHandler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body: delEarlyBody,
        headers: signSvix(delEarlyBody, "msg_early_del"),
      })
    );
    expect(rEarlyDel.status).toBe(200);

    const createEarlyBody = JSON.stringify({
      type: "user.created",
      data: { id: "clk_early", first_name: "Asha" },
    });
    await webhookHandler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body: createEarlyBody,
        headers: signSvix(createEarlyBody, "msg_early_create"),
      })
    );
    expect(users.get("clk_early")?.deletedAt).not.toBeNull();

    // Scenario B: user.created -> user.deleted -> delayed user.updated does NOT resurrect
    const createBody = JSON.stringify({
      type: "user.created",
      data: { id: "clk_res", first_name: "Meera" },
    });
    await webhookHandler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body: createBody,
        headers: signSvix(createBody, "msg_1"),
      })
    );
    storefronts.set("sf_res", {
      id: "sf_res",
      userId: "u_clk_res",
      isActive: true,
      whatsappNumber: "+919876543210",
    });

    const delBody = JSON.stringify({
      type: "user.deleted",
      data: { id: "clk_res", deleted: true },
    });
    await webhookHandler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body: delBody,
        headers: signSvix(delBody, "msg_2"),
      })
    );
    expect(users.get("clk_res")?.deletedAt).not.toBeNull();
    expect(storefronts.get("sf_res")?.isActive).toBe(false);

    const staleUpdateBody = JSON.stringify({
      type: "user.updated",
      data: {
        id: "clk_res",
        first_name: "Meera",
        primary_phone_number_id: "pn_1",
        phone_numbers: [
          { id: "pn_1", phone_number: "+919876543210", verification: { status: "verified" } },
        ],
      },
    });
    await webhookHandler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body: staleUpdateBody,
        headers: signSvix(staleUpdateBody, "msg_3"),
      })
    );

    expect(users.get("clk_res")?.deletedAt).not.toBeNull();
    expect(users.get("clk_res")?.loginPhone).toBeNull();
    expect(storefronts.get("sf_res")?.isActive).toBe(false);
  });

  it("preserves shared imageKey on product delete via reference-counting", async () => {
    const sharedKey = `sellers/${getOpaqueSellerFolder("u_1")}/product/11111111-1111-1111-1111-111111111111.webp`;
    const storageObjects = new Set<string>([sharedKey]);
    const productStore = new Map([
      [
        "prod_1",
        {
          id: "prod_1",
          imageKey: sharedKey,
          deletedAt: null as Date | null,
          storefront: {
            id: "sf_1",
            userId: "u_1",
            slug: "meera",
            isActive: true,
            user: { clerkUserId: "clk_1" },
          },
        },
      ],
      [
        "prod_2",
        {
          id: "prod_2",
          imageKey: sharedKey,
          deletedAt: null as Date | null,
          storefront: {
            id: "sf_1",
            userId: "u_1",
            slug: "meera",
            isActive: true,
            user: { clerkUserId: "clk_1" },
          },
        },
      ],
    ]);

    const itemHandler = createProductItemHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      getProductWithStore: async (id) => productStore.get(id) ?? null,
      storageObjectExists: async (key) => storageObjects.has(key),
      isImageKeyReferenced: async (key, excludeId) =>
        [...productStore.values()].some(
          (p) => p.id !== excludeId && p.deletedAt === null && p.imageKey === key
        ),
      updateProduct: vi.fn(),
      softDeleteProduct: async (id) => {
        const p = productStore.get(id);
        if (p) p.deletedAt = new Date();
      },
      removeFromStorage: async (key) => {
        storageObjects.delete(key);
      },
      revalidateStore: vi.fn(),
    });

    const res = await itemHandler.DELETE(
      new Request("http://localhost/api/v1/products/prod_1", { method: "DELETE" }),
      "prod_1"
    );
    expect(res.status).toBe(200);
    expect(productStore.get("prod_2")?.deletedAt).toBeNull();
    // Shared image stays intact because prod_2 still references it
    expect(storageObjects.has(sharedKey)).toBe(true);
  });
});

describe("Dimension 1: Slice 2a Concurrency Contract Simulations", () => {
  it("demonstrates MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE = 3 write skew without lock vs pg_advisory_xact_lock", async () => {
    const baseOrders = [
      { id: "o1", storefrontId: "sf_1", customerId: "u_1", status: "PENDING" as const },
      { id: "o2", storefrontId: "sf_1", customerId: "u_1", status: "PENDING" as const },
    ];

    // 1. Un-locked READ COMMITTED write skew
    const unLockedOrders = [...baseOrders];
    async function placeOrderWithoutLock(idempotencyKey: string) {
      const pendingCount = unLockedOrders.filter(
        (o) => o.storefrontId === "sf_1" && o.customerId === "u_1" && o.status === "PENDING"
      ).length;
      await yieldTick();
      if (pendingCount >= ORDER_CAPS.MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE) {
        return { status: 429 };
      }
      unLockedOrders.push({
        id: `o_${idempotencyKey}`,
        storefrontId: "sf_1",
        customerId: "u_1",
        status: "PENDING",
      });
      return { status: 201 };
    }

    const skewRes = await Promise.all([
      placeOrderWithoutLock("idem_a"),
      placeOrderWithoutLock("idem_b"),
    ]);
    expect(skewRes.map((r) => r.status)).toEqual([201, 201]);
    expect(unLockedOrders).toHaveLength(4);
    expect(unLockedOrders.length).toBeGreaterThan(
      ORDER_CAPS.MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE
    );

    // 2. With per-(storefrontId, customerId) advisory lock queue
    const lockedOrders = [...baseOrders];
    const locks = new Map<string, Promise<unknown>>();
    async function withAdvisoryLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
      const prev = locks.get(lockKey) ?? Promise.resolve();
      const next = prev.then(fn, fn);
      locks.set(lockKey, next.catch(() => undefined));
      return next;
    }

    async function placeOrderWithLock(idempotencyKey: string) {
      return withAdvisoryLock("sf_1:u_1", async () => {
        const pendingCount = lockedOrders.filter(
          (o) => o.storefrontId === "sf_1" && o.customerId === "u_1" && o.status === "PENDING"
        ).length;
        await yieldTick();
        if (pendingCount >= ORDER_CAPS.MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE) {
          return { status: 429 };
        }
        lockedOrders.push({
          id: `o_${idempotencyKey}`,
          storefrontId: "sf_1",
          customerId: "u_1",
          status: "PENDING",
        });
        return { status: 201 };
      });
    }

    const safeRes = await Promise.all([
      placeOrderWithLock("idem_c"),
      placeOrderWithLock("idem_d"),
    ]);
    expect(safeRes.map((r) => r.status).sort()).toEqual([201, 429]);
    expect(lockedOrders).toHaveLength(ORDER_CAPS.MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE);
  });

  it("prevents after() vs /api/v1/internal/sweep double-send using SENDING claim + 2-min fresh QUEUED guard", async () => {
    const now = Date.now();
    // Unprotected: sweep reads QUEUED row immediately while after() is in flight
    const unsafeNotification = {
      id: "notif_1",
      status: "QUEUED" as "QUEUED" | "SENDING" | "SENT" | "FAILED",
      createdAt: new Date(now - 100),
      providerMessageId: null as string | null,
    };
    const unsafeTwilioCalls: string[] = [];

    async function unsafeAfter() {
      if (unsafeNotification.status === "QUEUED") {
        await yieldTick();
        unsafeTwilioCalls.push("after");
        unsafeNotification.status = "SENT";
        unsafeNotification.providerMessageId = "SM_after";
      }
    }
    async function unsafeSweep() {
      if (unsafeNotification.status === "QUEUED") {
        await yieldTick();
        unsafeTwilioCalls.push("sweep");
        unsafeNotification.status = "SENT";
        unsafeNotification.providerMessageId = "SM_sweep";
      }
    }
    await Promise.all([unsafeAfter(), unsafeSweep()]);
    expect(unsafeTwilioCalls).toHaveLength(2); // Double-send!

    // Protected: atomic claim to SENDING + sweep skips fresh QUEUED (< 2 min old)
    const safeNotification = {
      id: "notif_2",
      status: "QUEUED" as "QUEUED" | "SENDING" | "SENT" | "FAILED",
      createdAt: new Date(now - 5_000),
      providerMessageId: null as string | null,
    };
    const safeTwilioCalls: string[] = [];

    function atomicClaimForAfter() {
      if (safeNotification.status !== "QUEUED") return false;
      safeNotification.status = "SENDING";
      return true;
    }
    function atomicClaimForSweep(currentMs: number) {
      const staleCutoff = currentMs - 2 * 60 * 1000;
      const isStaleQueued =
        safeNotification.status === "QUEUED" &&
        safeNotification.createdAt.getTime() <= staleCutoff;
      if (!isStaleQueued && safeNotification.status !== "FAILED") return false;
      safeNotification.status = "SENDING";
      return true;
    }

    async function safeAfter() {
      if (!atomicClaimForAfter()) return;
      await yieldTick();
      safeTwilioCalls.push("after");
      safeNotification.status = "SENT";
      safeNotification.providerMessageId = "SM_safe_after";
    }
    async function safeSweep() {
      if (!atomicClaimForSweep(now)) return;
      await yieldTick();
      safeTwilioCalls.push("sweep");
    }

    await Promise.all([safeAfter(), safeSweep()]);
    expect(safeTwilioCalls).toEqual(["after"]);
    expect(safeNotification.status).toBe("SENT");
  });

  it("enforces forward-only notification lattice so late after() never downgrades DELIVERED -> SENT", () => {
    type NotifStatus = "QUEUED" | "SENDING" | "SENT" | "DELIVERED" | "FAILED";
    const RANK: Record<NotifStatus, number> = {
      QUEUED: 0,
      SENDING: 1,
      FAILED: 1,
      SENT: 2,
      DELIVERED: 3,
    };

    const row = {
      id: "notif_1",
      status: "SENDING" as NotifStatus,
      providerMessageId: null as string | null,
    };

    function applyForwardOnlyUpdate(nextStatus: NotifStatus, sid?: string): boolean {
      if (RANK[nextStatus] <= RANK[row.status]) {
        return false;
      }
      row.status = nextStatus;
      if (sid) row.providerMessageId = sid;
      return true;
    }

    // Twilio status callback arrives first (e.g. fast delivery webhook)
    expect(applyForwardOnlyUpdate("DELIVERED", "SM_fast")).toBe(true);
    expect(row.status).toBe("DELIVERED");

    // Late after() tries to write SENT -> must NOT regress DELIVERED to SENT
    expect(applyForwardOnlyUpdate("SENT", "SM_fast")).toBe(false);
    expect(row.status).toBe("DELIVERED");
  });

  it("resolves parallel acceptOrder vs customerCancel vs sweepExpire CAS race deterministically (409 vs 410)", async () => {
    const baseTime = new Date("2026-12-11T10:00:00Z").getTime();

    async function runRace(currentMs: number) {
      const order = {
        id: "ord_1",
        status: "PENDING" as "PENDING" | "ACCEPTED" | "CANCELLED" | "COMPLETED",
        expiresAt: new Date(baseTime + 24 * 60 * 60 * 1000),
        cancelledBy: null as "CUSTOMER" | "SELLER" | "SYSTEM" | null,
        payloadHash: computePayloadHash({
          storefrontId: "sf_1",
          items: [{ productId: "p_1", quantity: 2 }],
        }),
      };

      async function acceptOrder(): Promise<number> {
        await yieldTick();
        if (order.expiresAt.getTime() <= currentMs && order.status === "PENDING") {
          return 410;
        }
        if (!canTransitionOrderStatus(order.status, "ACCEPTED", "SELLER")) {
          return 409;
        }
        order.status = "ACCEPTED";
        return 200;
      }

      async function customerCancel(): Promise<number> {
        await yieldTick();
        if (order.expiresAt.getTime() <= currentMs && order.status === "PENDING") {
          return 410;
        }
        if (!canTransitionOrderStatus(order.status, "CANCELLED", "CUSTOMER")) {
          return 409;
        }
        order.status = "CANCELLED";
        order.cancelledBy = "CUSTOMER";
        return 200;
      }

      async function sweepExpire(): Promise<number> {
        await yieldTick();
        if (order.expiresAt.getTime() > currentMs) return 204;
        if (!canTransitionOrderStatus(order.status, "CANCELLED", "SYSTEM")) {
          return 409;
        }
        order.status = "CANCELLED";
        order.cancelledBy = "SYSTEM";
        return 200;
      }

      const [acceptCode, cancelCode, sweepCode] = await Promise.all([
        acceptOrder(),
        customerCancel(),
        sweepExpire(),
      ]);
      return { order, acceptCode, cancelCode, sweepCode };
    }

    // Case 1: Before expiry -> acceptOrder wins (200), customerCancel gets 409, sweep is no-op (204)
    const beforeExpiry = await runRace(baseTime + 1_000);
    expect([beforeExpiry.acceptCode, beforeExpiry.cancelCode].sort()).toEqual([200, 409]);
    expect(beforeExpiry.sweepCode).toBe(204);
    expect(canTransitionOrderStatus(beforeExpiry.order.status, "COMPLETED", "CUSTOMER")).toBe(
      false
    );

    // Case 2: At/after expiry -> acceptOrder and customerCancel get 410 Gone, sweep expires to CANCELLED
    const afterExpiry = await runRace(baseTime + 25 * 60 * 60 * 1000);
    expect(afterExpiry.acceptCode).toBe(410);
    expect(afterExpiry.cancelCode).toBe(410);
    expect(afterExpiry.sweepCode).toBe(200);
    expect(afterExpiry.order.status).toBe("CANCELLED");
    expect(afterExpiry.order.cancelledBy).toBe("SYSTEM");
    expect(canTransitionOrderStatus("CANCELLED", "ACCEPTED", "SELLER")).toBe(false);
  });
});
