import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dispatchOrderPush, notifySellerOfOrder, validPushEndpoint } from "@/lib/order-push";
import { sendOrderWhatsAppMessage } from "@/lib/whatsapp";

const { findUnique, deleteMany, getSession, send, retry, finish } = vi.hoisted(() => ({
  findUnique: vi.fn(), deleteMany: vi.fn(), getSession: vi.fn(), send: vi.fn(), retry: vi.fn(), finish: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: () => [{ orderId: "order-4", endpoint: device.endpoint, sessionId: device.sessionId, attempts: 1 }], sellerPushJob: { updateMany: retry, deleteMany: finish }, order: { findUnique }, sellerPushSubscription: { deleteMany } } }));
vi.mock("@clerk/nextjs/server", () => ({ clerkClient: async () => ({ sessions: { getSession } }) }));
vi.mock("web-push", () => ({ sendNotification: send }));

const device = {
  endpoint: "https://fcm.googleapis.com/wp/abc", sessionId: "seller-session",
  p256dh: "test", auth: "test", locale: "en",
};
const order = {
  orderNumber: 4, status: "PENDING", totalPaise: 25500, items: [{ quantity: 2 }, { quantity: 1 }],
  customerPhone: "+919999999999",
  storefront: {
    isActive: true, user: { clerkUserId: "seller", deletedAt: null },
    pushSubscriptions: [device],
  },
};
beforeEach(() => {
  vi.stubEnv("VAPID_PUBLIC_KEY", "fixture");
  vi.stubEnv("VAPID_PRIVATE_KEY", "fixture");
  vi.stubEnv("VAPID_SUBJECT", "mailto:shop@example.com");
  findUnique.mockResolvedValue(order);
  getSession.mockResolvedValue({ userId: "seller", status: "active" });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("sends only the order summary and deep link identifier to the seller", async () => {
  await dispatchOrderPush("order-4", { endpoint: device.endpoint, sessionId: device.sessionId });
  expect(send).toHaveBeenCalledTimes(1);
  const [target, body] = send.mock.calls[0];
  expect(target.endpoint).toBe(device.endpoint);
  expect(JSON.parse(body)).toEqual({
    title: "New order #0004", body: "3 items · ₹255.00 · View order", orderId: "order-4",
  });
  expect(body).not.toContain(order.customerPhone);
});

it("removes expired endpoints without suppressing delivery to other devices", async () => {
  findUnique.mockResolvedValue({ ...order, storefront: { ...order.storefront, pushSubscriptions: [
    device, { ...device, endpoint: device.endpoint + "2", locale: "hi" },
  ] } });
  send.mockRejectedValueOnce({ statusCode: 410 }).mockResolvedValueOnce({});
  await dispatchOrderPush("order-4", { endpoint: device.endpoint, sessionId: device.sessionId });
  expect(send).toHaveBeenCalledTimes(2);
  expect(deleteMany).toHaveBeenCalledWith({ where: { endpoint: device.endpoint, sessionId: device.sessionId } });
  expect(send.mock.calls[1][1]).toContain("ऑर्डर");
});

it("skips cancelled orders, signed-out sessions and mismatched sellers", async () => {
  findUnique.mockResolvedValueOnce({ ...order, status: "CANCELLED" });
  getSession.mockResolvedValueOnce({ userId: "seller", status: "revoked" })
    .mockResolvedValueOnce({ userId: "another", status: "active" });
  for (let i = 0; i < 3; i++) await dispatchOrderPush("order-4", { endpoint: device.endpoint, sessionId: device.sessionId });
  expect(send).not.toHaveBeenCalled();
  expect(deleteMany).toHaveBeenCalledTimes(2);
});

it("rejects untrusted subscription destinations", () => {
  for (const url of ["https://localhost/private", "http://fcm.googleapis.com/test",
    "https://fcm.googleapis.com.example.com/test", "https://fcm.googleapis.com:3000/test"]) {
    expect(validPushEndpoint(url)).toBe(false);
  }
});

it("does not contact WhatsApp for legacy order jobs, even with the old Meta flag", async () => {
  vi.stubEnv("WHATSAPP_ORDER_PROVIDER", "meta-test");
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  await expect(sendOrderWhatsAppMessage({ toPhoneE164: "+919999999999", body: "test" })).rejects.toThrow(/disabled/);
  expect(request).not.toHaveBeenCalled();
});

it("reschedules a temporary failure and removes the job on success", async () => {
  send.mockRejectedValueOnce({ statusCode: 503 }).mockResolvedValueOnce({});
  await notifySellerOfOrder();
  expect(retry).toHaveBeenCalledWith(expect.objectContaining({data:{due:expect.any(Date)}}));
  expect(finish).not.toHaveBeenCalled();
  await notifySellerOfOrder();
  expect(finish).toHaveBeenCalledTimes(1);
});
