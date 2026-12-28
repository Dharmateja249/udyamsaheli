import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaOrderTransitionDeps, createPrismaNotificationSendDeps } from "@/lib/orders-service";

const db = vi.hoisted(() => ({
  order: { findFirst: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
  paymentEvent: { create: vi.fn() },
  orderNotification: { updateMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { ...db, $transaction: (fn: (tx: typeof db) => unknown) => fn(db) },
}));

const deps = createPrismaOrderTransitionDeps();
const actor = { orderId: "ord_1", sellerUserId: "seller_1" };
const previous = { paymentStatus: "UNPAID", upfrontPaise: 3000, totalPaise: 10000 };

describe("Order persistence guards", () => {
  beforeEach(() => {
    db.order.findFirst.mockResolvedValue(previous);
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.order.findUnique.mockResolvedValue(null);
  });

  it("requires the agreed amount before ready and full settlement before completion", async () => {
    await deps.ready.casReadyOrder({ ...actor, now: new Date() });
    expect(db.order.updateMany.mock.calls[0][0].where.OR).toEqual([
      { paymentPolicySnapshot: "FULL_ON_PICKUP" },
      { paymentPolicySnapshot: "ADVANCE_PERCENT", paymentStatus: "ADVANCE_PAID" },
      { paymentStatus: "PAID" },
    ]);
    await deps.complete.casCompleteOrder({ ...actor, now: new Date() });
    expect(db.order.updateMany.mock.calls[1][0].where.paymentStatus).toBe("PAID");
  });

  it("binds advance confirmation to policy and records cumulative paise", async () => {
    await deps.markPaid.casMarkOrderPaid({ ...actor, paymentStatus: "ADVANCE_PAID" });
    expect(db.order.updateMany.mock.calls[0][0].where).toMatchObject({
      paymentPolicySnapshot: "ADVANCE_PERCENT", paymentStatus: "UNPAID", upfrontPaise: { gt: 0 },
      storefront: { userId: actor.sellerUserId, isActive: true },
    });
    expect(db.paymentEvent.create).toHaveBeenCalledWith({
      data: { ...actor, previous: "UNPAID", confirmed: "ADVANCE_PAID", receivedPaise: 3000 },
    });
  });

  it("rejects reversal and lost concurrent updates without recording a receipt", async () => {
    db.order.findFirst.mockResolvedValueOnce({ ...previous, paymentStatus: "PAID" });
    await deps.markPaid.casMarkOrderPaid({ ...actor, paymentStatus: "UNPAID" });
    expect(db.order.updateMany).not.toHaveBeenCalled();
    db.order.updateMany.mockResolvedValueOnce({ count: 0 });
    await deps.markPaid.casMarkOrderPaid({ ...actor, paymentStatus: "PAID" });
    expect(db.paymentEvent.create).not.toHaveBeenCalled();
  });

  it("rejects failures from a stale sending attempt", async () => {
    db.orderNotification.updateMany.mockResolvedValue({ count: 0 });
    const updated = await createPrismaNotificationSendDeps().markNotificationFailed({
      attempts: 2, notificationId: "n1", lastError: "timeout", nextRetryAt: null,
    });
    expect(updated).toBe(false);
    expect(db.orderNotification.updateMany.mock.calls[0][0].where).toEqual({
      id: "n1", attempts: 2, status: "SENDING",
    });
  });
});
