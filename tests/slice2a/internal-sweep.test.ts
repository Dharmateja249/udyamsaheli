import fs from "node:fs";
import path from "node:path";
import type { NotificationStatus, OrderStatus } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { createInternalSweepHandler } from "@/app/api/v1/internal/sweep/handler";
import { NOTIFICATION_CONFIG } from "@/lib/domain";
import {
  PENDING_EXPIRY_CANCEL_REASON,
  STALE_NOTIFICATION_CLAIM_MS,
  SWEEP_NOTIFICATION_BATCH_LIMIT,
  buildPendingExpiryUpdate,
  computeNextNotificationFailureState,
  computeNotificationRetryDelayMs,
  type ClaimedNotificationPayload,
  type InternalSweepDeps,
  type SweepNotificationOutcome,
} from "@/lib/orders-service";
import {
  PERMANENT_TWILIO_ERROR_CODES,
  TwilioDeliveryError,
} from "@/lib/whatsapp";

const ROOT = process.cwd();
const TEST_SWEEP_SECRET = "super-secret-sweep-token-32bytes";

interface InMemoryOrder {
  id: string;
  orderNumber: number;
  status: OrderStatus;
  expiresAt: Date;
  cancelledBy: "SELLER" | "CUSTOMER" | "SYSTEM" | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  sellerWhatsappNumber: string | null;
}

interface InMemoryNotification {
  id: string;
  orderId: string;
  status: NotificationStatus;
  attempts: number;
  providerMessageId: string | null;
  notifiedAt: Date | null;
  nextRetryAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeSweepHarness(options?: {
  sweepSecret?: string | undefined;
  nowMs?: number;
  orders?: InMemoryOrder[];
  notifications?: InMemoryNotification[];
  sendImpl?: (params: {
    toPhoneE164: string;
    body: string;
  }) => Promise<{ providerMessageId: string | null }>;
}) {
  const nowMs = options?.nowMs ?? Date.UTC(2026, 5, 1, 12, 0, 0);
  const nowDate = new Date(nowMs);
  const callLog: string[] = [];

  const orders: InMemoryOrder[] = options?.orders ?? [];
  const notifications: InMemoryNotification[] = options?.notifications ?? [];

  const sendWhatsAppMock = vi.fn(
    options?.sendImpl ??
      (async () => {
        callLog.push("twilioHttp");
        return { providerMessageId: "SM_SWEEP_1" };
      })
  );

  const applyOutcomesMock = vi.fn(
    async (outcomes: SweepNotificationOutcome[]) => {
      callLog.push("applyTxStart");
      for (const outcome of outcomes) {
        const notif = notifications.find((n) => n.id === outcome.notificationId);
        if (!notif) continue;
        if (outcome.outcome === "SENT") {
          notif.status = "SENT";
          notif.providerMessageId =
            notif.providerMessageId ?? outcome.providerMessageId;
          notif.notifiedAt = notif.notifiedAt ?? outcome.notifiedAt;
          notif.nextRetryAt = null;
          notif.lastError = null;
          notif.updatedAt = outcome.notifiedAt;
        } else {
          notif.status = "FAILED";
          notif.nextRetryAt = outcome.nextRetryAt;
          notif.lastError = outcome.lastError;
          notif.updatedAt = nowDate;
        }
      }
      callLog.push("applyTxEnd");
    }
  );

  const deps: InternalSweepDeps = {
    sweepSecret:
      options && "sweepSecret" in options
        ? options.sweepSecret
        : TEST_SWEEP_SECRET,
    publicBaseUrl: "https://udyamsaheli.in",
    now: () => nowDate,
    expirePendingOrders: async (now) => {
      callLog.push("expire");
      const spec = buildPendingExpiryUpdate(now);
      let count = 0;
      for (const order of orders) {
        if (
          order.status === spec.where.status &&
          order.expiresAt.getTime() <= spec.where.expiresAt.lte.getTime()
        ) {
          order.status = spec.data.status;
          order.cancelledBy = spec.data.cancelledBy;
          order.cancelledAt = spec.data.cancelledAt;
          order.cancelReason = spec.data.cancelReason;
          count += 1;
        }
      }
      return count;
    },
    claimDueNotificationsTx: async ({
      now,
      staleCutoff,
      maxAttempts,
      limit,
    }) => {
      callLog.push("claimTxStart");
      const claimed: ClaimedNotificationPayload[] = [];
      const sorted = [...notifications].sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
      );
      for (const n of sorted) {
        if (
          n.status === "SENDING" &&
          n.updatedAt.getTime() <= staleCutoff.getTime() &&
          n.attempts >= maxAttempts
        ) {
          n.status = "FAILED";
          n.nextRetryAt = null;
          n.lastError = n.lastError ?? "max_attempts_exceeded";
          continue;
        }

        const isDueFailed =
          n.status === "FAILED" &&
          n.nextRetryAt !== null &&
          n.nextRetryAt.getTime() <= now.getTime() &&
          n.attempts < maxAttempts;
        const isStaleQueued =
          n.status === "QUEUED" &&
          n.createdAt.getTime() <= staleCutoff.getTime() &&
          n.attempts < maxAttempts;
        const isStaleSending =
          n.status === "SENDING" &&
          n.updatedAt.getTime() <= staleCutoff.getTime() &&
          n.attempts < maxAttempts;

        if (!isDueFailed && !isStaleQueued && !isStaleSending) {
          continue;
        }
        if (claimed.length >= limit) break;

        n.status = "SENDING";
        n.attempts += 1;
        n.updatedAt = now;

        const ord = orders.find((o) => o.id === n.orderId)!;
        claimed.push({
          notificationId: n.id,
          orderId: ord.id,
          orderNumber: ord.orderNumber,
          orderStatus: ord.status,
          attempts: n.attempts,
          customerName: "Asha Devi",
          customerPhone: "+919811112222",
          totalPaise: 25000,
          notes: "",
          items: [{ title: "Mango Pickle", quantity: 1 }],
          sellerWhatsappNumber: ord.sellerWhatsappNumber,
        });
      }
      callLog.push("claimTxEnd");
      return claimed;
    },
    sendWhatsAppMessage: sendWhatsAppMock,
    applySweepNotificationOutcomesTx: applyOutcomesMock,
  };

  return {
    handler: createInternalSweepHandler(deps),
    orders,
    notifications,
    callLog,
    sendWhatsAppMock,
    applyOutcomesMock,
    nowMs,
  };
}

describe("Slice 2a — Internal Sweep, Phase A Expiry & Phase B 2-Phase Notification Recovery", () => {
  describe("1. Fail-closed secret verification (SWEEP_SECRET)", () => {
    it("returns 503 when SWEEP_SECRET is missing/blank and 401 on bad/missing Bearer tokens", async () => {
      const missingSecret = makeSweepHarness({ sweepSecret: undefined });
      const res503 = await missingSecret.handler(
        new Request("http://localhost/api/v1/internal/sweep", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_SWEEP_SECRET}` },
        })
      );
      expect(res503.status).toBe(503);

      const blankSecret = makeSweepHarness({ sweepSecret: "   " });
      const res503Blank = await blankSecret.handler(
        new Request("http://localhost/api/v1/internal/sweep", {
          method: "POST",
        })
      );
      expect(res503Blank.status).toBe(503);

      const h = makeSweepHarness();
      for (const badAuth of [
        undefined,
        `Basic ${TEST_SWEEP_SECRET}`,
        "Bearer ",
        "Bearer wrong-secret",
        `Bearer ${TEST_SWEEP_SECRET}extra`,
      ]) {
        const res = await h.handler(
          new Request("http://localhost/api/v1/internal/sweep", {
            method: "POST",
            headers: badAuth ? { authorization: badAuth } : {},
          })
        );
        expect(res.status).toBe(401);
      }

      // Case-insensitive "bearer" prefix succeeds
      const okRes = await h.handler(
        new Request("http://localhost/api/v1/internal/sweep", {
          method: "POST",
          headers: { authorization: `bearer ${TEST_SWEEP_SECRET}` },
        })
      );
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({
        expiredOrdersCount: 0,
        claimedNotificationsCount: 0,
        sentCount: 0,
        failedCount: 0,
      });
      expect(h.sendWhatsAppMock).not.toHaveBeenCalled();
      expect(h.applyOutcomesMock).not.toHaveBeenCalled();
    });
  });

  describe("2. Phase A SYSTEM expiry & Phase B stale claim + 2-phase TX separation (D1-08, D3-06)", () => {
    it("expires only overdue PENDING orders with SYSTEM actor and recovers stale >2min notifications outside DB tx", async () => {
      const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      const staleTime = new Date(nowMs - STALE_NOTIFICATION_CLAIM_MS - 1_000);
      const freshTime = new Date(nowMs - 30_000);

      const h = makeSweepHarness({
        nowMs,
        orders: [
          {
            id: "ord_expired",
            orderNumber: 1,
            status: "PENDING",
            expiresAt: new Date(nowMs - 1_000),
            cancelledBy: null,
            cancelledAt: null,
            cancelReason: null,
            sellerWhatsappNumber: "+919876543210",
          },
          {
            id: "ord_fresh_pending",
            orderNumber: 2,
            status: "PENDING",
            expiresAt: new Date(nowMs + 3_600_000),
            cancelledBy: null,
            cancelledAt: null,
            cancelReason: null,
            sellerWhatsappNumber: "+919876543210",
          },
          {
            id: "ord_accepted_overdue",
            orderNumber: 3,
            status: "ACCEPTED",
            expiresAt: new Date(nowMs - 10_000),
            cancelledBy: null,
            cancelledAt: null,
            cancelReason: null,
            sellerWhatsappNumber: "+919876543210",
          },
        ],
        notifications: [
          {
            id: "n_fresh_queued",
            orderId: "ord_fresh_pending",
            status: "QUEUED",
            attempts: 0,
            providerMessageId: null,
            notifiedAt: null,
            nextRetryAt: null,
            lastError: null,
            createdAt: freshTime,
            updatedAt: freshTime,
          },
          {
            id: "n_stale_queued",
            orderId: "ord_fresh_pending",
            status: "QUEUED",
            attempts: 0,
            providerMessageId: null,
            notifiedAt: null,
            nextRetryAt: null,
            lastError: null,
            createdAt: staleTime,
            updatedAt: staleTime,
          },
          {
            id: "n_stale_sending",
            orderId: "ord_accepted_overdue",
            status: "SENDING",
            attempts: 1,
            providerMessageId: null,
            notifiedAt: null,
            nextRetryAt: null,
            lastError: null,
            createdAt: staleTime,
            updatedAt: staleTime,
          },
          {
            id: "n_due_failed",
            orderId: "ord_fresh_pending",
            status: "FAILED",
            attempts: 2,
            providerMessageId: null,
            notifiedAt: null,
            nextRetryAt: new Date(nowMs - 1_000),
            lastError: "network_error",
            createdAt: staleTime,
            updatedAt: staleTime,
          },
          {
            id: "n_future_failed",
            orderId: "ord_fresh_pending",
            status: "FAILED",
            attempts: 2,
            providerMessageId: null,
            notifiedAt: null,
            nextRetryAt: new Date(nowMs + 60_000),
            lastError: "network_error",
            createdAt: staleTime,
            updatedAt: staleTime,
          },
          {
            id: "n_exhausted",
            orderId: "ord_fresh_pending",
            status: "FAILED",
            attempts: NOTIFICATION_CONFIG.MAX_ATTEMPTS,
            providerMessageId: null,
            notifiedAt: null,
            nextRetryAt: new Date(nowMs - 1_000),
            lastError: "network_error",
            createdAt: staleTime,
            updatedAt: staleTime,
          },
        ],
      });

      const res = await h.handler(
        new Request("http://localhost/api/v1/internal/sweep", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_SWEEP_SECRET}` },
        })
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        expiredOrdersCount: 1,
        claimedNotificationsCount: 3,
        sentCount: 3,
        failedCount: 0,
      });

      // Phase A assertions
      const expired = h.orders.find((o) => o.id === "ord_expired")!;
      expect(expired.status).toBe("CANCELLED");
      expect(expired.cancelledBy).toBe("SYSTEM");
      expect(expired.cancelReason).toBe(PENDING_EXPIRY_CANCEL_REASON);
      expect(h.orders.find((o) => o.id === "ord_fresh_pending")!.status).toBe(
        "PENDING"
      );
      expect(
        h.orders.find((o) => o.id === "ord_accepted_overdue")!.status
      ).toBe("ACCEPTED");

      // Phase B assertions: fresh QUEUED, future FAILED, and exhausted skipped
      expect(h.notifications.find((n) => n.id === "n_fresh_queued")!.status).toBe(
        "QUEUED"
      );
      expect(
        h.notifications.find((n) => n.id === "n_future_failed")!.status
      ).toBe("FAILED");
      expect(h.notifications.find((n) => n.id === "n_exhausted")!.status).toBe(
        "FAILED"
      );

      // Verify strict 2-phase execution order (Twilio HTTP strictly between claimTx and applyTx)
      expect(h.callLog).toEqual([
        "expire",
        "claimTxStart",
        "claimTxEnd",
        "twilioHttp",
        "twilioHttp",
        "twilioHttp",
        ...Array(3).fill(["applyTxStart", "applyTxEnd"]).flat(),
      ]);
    });

    it("reports a lost notification claim as a failure", async () => {
      const h = makeSweepHarness();
      const deps = {
        sweepSecret: TEST_SWEEP_SECRET,
        expirePendingOrders: async () => 0,
        claimDueNotificationsTx: async () => [{
          notificationId: "n", orderId: "o", orderNumber: 1,
          orderStatus: "PENDING" as const, attempts: 2,
          customerName: "Test", customerPhone: "+919876543210",
          totalPaise: 10000, notes: "", items: [], sellerWhatsappNumber: "+919876543211",
        }],
        sendWhatsAppMessage: h.sendWhatsAppMock,
        applySweepNotificationOutcomesTx: vi.fn(async () => 0),
      };
      const res = await createInternalSweepHandler(deps)(new Request("https://example.org/api/v1/internal/sweep", {
        method: "POST", headers: { authorization: "Bearer " + TEST_SWEEP_SECRET },
      }));
      expect(await res.json()).toMatchObject({ sentCount: 0, failedCount: 1 });
      expect(deps.applySweepNotificationOutcomesTx).toHaveBeenCalledWith([
        expect.objectContaining({ attempts: 2, notificationId: "n", outcome: "SENT" }),
      ]);
    });

    it("marks cancelled orders and missing seller WhatsApp as permanent FAILED without calling Twilio", async () => {
      const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      const staleTime = new Date(nowMs - STALE_NOTIFICATION_CLAIM_MS - 5_000);
      const h = makeSweepHarness({
        nowMs,
        orders: [
          {
            id: "ord_cancelled",
            orderNumber: 10,
            status: "CANCELLED",
            expiresAt: new Date(nowMs + 10_000),
            cancelledBy: "CUSTOMER",
            cancelledAt: nowMs ? new Date(nowMs - 5_000) : null,
            cancelReason: "Never mind",
            sellerWhatsappNumber: "+919876543210",
          },
          {
            id: "ord_no_wa",
            orderNumber: 11,
            status: "PENDING",
            expiresAt: new Date(nowMs + 60_000),
            cancelledBy: null,
            cancelledAt: null,
            cancelReason: null,
            sellerWhatsappNumber: null,
          },
        ],
        notifications: [
          {
            id: "n_cancelled",
            orderId: "ord_cancelled",
            status: "QUEUED",
            attempts: 0,
            providerMessageId: null,
            notifiedAt: null,
            nextRetryAt: null,
            lastError: null,
            createdAt: staleTime,
            updatedAt: staleTime,
          },
          {
            id: "n_no_wa",
            orderId: "ord_no_wa",
            status: "QUEUED",
            attempts: 0,
            providerMessageId: null,
            notifiedAt: null,
            nextRetryAt: null,
            lastError: null,
            createdAt: staleTime,
            updatedAt: staleTime,
          },
        ],
      });

      const res = await h.handler(
        new Request("http://localhost/api/v1/internal/sweep", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_SWEEP_SECRET}` },
        })
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        expiredOrdersCount: 0,
        claimedNotificationsCount: 2,
        sentCount: 0,
        failedCount: 2,
      });
      expect(h.sendWhatsAppMock).not.toHaveBeenCalled();

      const nCancelled = h.notifications.find((n) => n.id === "n_cancelled")!;
      expect(nCancelled.lastError).toBe("order_cancelled");
      expect(nCancelled.nextRetryAt).toBeNull();

      const nNoWa = h.notifications.find((n) => n.id === "n_no_wa")!;
      expect(nNoWa.lastError).toBe("missing_seller_whatsapp");
      expect(nNoWa.nextRetryAt).toBeNull();
    });
  });

  describe("3. Exponential backoff (2^attempts * 60s) & permanent/4xx cutoff (D3-05)", () => {
    it("schedules 2m, 4m, 8m, 16m retries for transient failures and stops at MAX_ATTEMPTS = 5", () => {
      const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      for (const attempts of [1, 2, 3, 4]) {
        expect(computeNotificationRetryDelayMs(attempts)).toBe(
          Math.pow(2, attempts) * 60_000
        );
        const state = computeNextNotificationFailureState({
          attempts,
          nowMs,
          error: new Error("Twilio API error (503): unavailable"),
        });
        expect(state.nextRetryAt?.getTime()).toBe(
          nowMs + Math.pow(2, attempts) * 60_000
        );
      }

      const finalState = computeNextNotificationFailureState({
        attempts: NOTIFICATION_CONFIG.MAX_ATTEMPTS,
        nowMs,
        error: new Error("Twilio API error (429): rate limited"),
      });
      expect(finalState.nextRetryAt).toBeNull();
    });

    it("stops immediately (nextRetryAt: null) on permanent Twilio error codes and non-429 4xx HTTP errors", async () => {
      const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      const staleTime = new Date(nowMs - STALE_NOTIFICATION_CLAIM_MS - 1_000);

      for (const code of PERMANENT_TWILIO_ERROR_CODES) {
        const h = makeSweepHarness({
          nowMs,
          orders: [
            {
              id: "ord_1",
              orderNumber: 1,
              status: "PENDING",
              expiresAt: new Date(nowMs + 60_000),
              cancelledBy: null,
              cancelledAt: null,
              cancelReason: null,
              sellerWhatsappNumber: "+919876543210",
            },
          ],
          notifications: [
            {
              id: "n_1",
              orderId: "ord_1",
              status: "QUEUED",
              attempts: 0,
              providerMessageId: null,
              notifiedAt: null,
              nextRetryAt: null,
              lastError: null,
              createdAt: staleTime,
              updatedAt: staleTime,
            },
          ],
          sendImpl: async () => {
            throw new TwilioDeliveryError(`Twilio ${code}`, code);
          },
        });

        const res = await h.handler(
          new Request("http://localhost/api/v1/internal/sweep", {
            method: "POST",
            headers: { authorization: `Bearer ${TEST_SWEEP_SECRET}` },
          })
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          expiredOrdersCount: 0,
          claimedNotificationsCount: 1,
          sentCount: 0,
          failedCount: 1,
        });
        expect(h.notifications[0].nextRetryAt).toBeNull();
        expect(h.notifications[0].lastError).toContain(`permanent_${code}`);
      }

      const client400State = computeNextNotificationFailureState({
        attempts: 1,
        nowMs,
        error: new Error("Twilio API error (400): bad request"),
      });
      expect(client400State.nextRetryAt).toBeNull();
      expect(client400State.classification.isPermanent).toBe(true);
    });
  });

  describe("4. Static Prisma sweep & proxy audit", () => {
    it("keeps expiry and proxy bypass while disabling legacy WhatsApp retries", () => {
      expect(STALE_NOTIFICATION_CLAIM_MS).toBe(120_000);
      expect(SWEEP_NOTIFICATION_BATCH_LIMIT).toBe(20);

      const sweepRoute = fs.readFileSync(
        path.join(ROOT, "src/app/api/v1/internal/sweep/route.ts"),
        "utf8"
      );
      expect(sweepRoute).toContain("createPrismaInternalSweepDeps");

      const proxyFile = fs.readFileSync(
        path.join(ROOT, "src/proxy.ts"),
        "utf8"
      );
      expect(proxyFile).toContain("/api/v1/internal/sweep");

      const ordersService = fs.readFileSync(
        path.join(ROOT, "src/lib/orders-service.ts"),
        "utf8"
      );
      expect(ordersService).toContain("claimDueNotificationsTx: async () => []");
      expect(ordersService).toContain('COALESCE("providerMessageId"');
      expect(ordersService).toContain('COALESCE("notifiedAt"');
    });
  });
});
