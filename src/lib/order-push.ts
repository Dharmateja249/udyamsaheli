import { clerkClient } from "@clerk/nextjs/server";
import { sendNotification } from "web-push";
import { prisma } from "@/lib/prisma";

// A subscription is browser input. Only send to known HTTPS push services.
export function validPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      !url.hash && url.pathname !== "/" && (
        url.hostname === "fcm.googleapis.com" ||
        url.hostname === "updates.push.services.mozilla.com" ||
        url.hostname === "web.push.apple.com" ||
        url.hostname === "wns2-pn1p.notify.windows.com" ||
        url.hostname.endsWith(".notify.windows.com")
      );
  } catch {
    return false;
  }
}

export function pushKeys() {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject || !/^(mailto:|https:\/\/)/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

export function orderSummary(order: {
  orderNumber: number; totalPaise: number | null; items: { quantity: number }[];
}, locale: string) {
  const count = order.items.reduce((sum, item) => sum + item.quantity, 0);
  const number = "#" + String(order.orderNumber).padStart(4, "0");
  const total = order.totalPaise === null ? "" : " · ₹" + (order.totalPaise / 100).toFixed(2);
  return locale === "hi"
    ? { title: "नया ऑर्डर " + number, body: count + " सामान" + total + " · विवरण देखें" }
    : { title: "New order " + number, body: count + (count === 1 ? " item" : " items") + total + " · View order" };
}

export async function dispatchOrderPush(orderId: string, target: { endpoint: string; sessionId: string }) {
  const vapidDetails = pushKeys();
  if (!vapidDetails) throw new Error("Missing Web Push settings");
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      orderNumber: true, expiresAt: true, status: true, totalPaise: true,
      items: { select: { quantity: true } },
      storefront: {
        select: {
          isActive: true, user: { select: { clerkUserId: true, deletedAt: true } },
          pushSubscriptions: { where: target },
        },
      },
    },
  });
  if (!order || order.expiresAt <= new Date() || order.status !== "PENDING" || !order.storefront.isActive || order.storefront.user.deletedAt) return;
  const subscriptions = order.storefront.pushSubscriptions;
  if (!subscriptions.length) return;
  const clerk = await clerkClient();

  await Promise.all(subscriptions.map(async (sub) => {
    const remove = () => prisma.sellerPushSubscription.deleteMany({
      where: { endpoint: sub.endpoint, sessionId: sub.sessionId },
    });
    if (!validPushEndpoint(sub.endpoint)) return remove();
    try {
      const session = await clerk.sessions.getSession(sub.sessionId);
      if (session.status !== "active" || session.userId !== order.storefront.user.clerkUserId) {
        return remove();
      }
      // Keep customer contact details off the lock screen.
      const payload = orderSummary(order, sub.locale);
      await sendNotification(
        { endpoint: sub.endpoint, keys: { auth: sub.auth, p256dh: sub.p256dh } },
        JSON.stringify({ ...payload, orderId }),
        { vapidDetails, TTL: 3600, urgency: "high", timeout: 8000 }
      );
    } catch (err) {
      const code = (err as { statusCode?: number; status?: number }).statusCode ??
        (err as { status?: number }).status;
      if (code === 404 || code === 410) return remove();
      throw err;
    }
  }));
}

export async function notifySellerOfOrder(orderId?: string) {
  // Lease committed jobs before network calls. A crashed sender leaves a time-limited lease.
  const jobs = await prisma.$queryRaw<Array<{ orderId: string; endpoint: string; sessionId: string; attempts: number }>>`
    UPDATE seller_push_jobs j SET attempts = attempts + 1, due = NOW() + interval '2 minutes'
    WHERE ("orderId", endpoint) IN (
      SELECT "orderId", endpoint FROM seller_push_jobs
      WHERE due <= NOW() AND (${orderId ?? null}::text IS NULL OR "orderId" = ${orderId ?? null})
      ORDER BY due LIMIT 20 FOR UPDATE SKIP LOCKED
    ) RETURNING "orderId", endpoint, "sessionId", attempts
  `;
  await Promise.all(jobs.map(async job => {
    const { orderId, endpoint, attempts } = job;
    const where = { orderId, endpoint, attempts };
    try {
      if (attempts <= 5) await dispatchOrderPush(orderId, { endpoint, sessionId: job.sessionId });
      await prisma.sellerPushJob.deleteMany({ where });
    } catch {
      if (attempts >= 5) {
        console.warn("Browser alert exhausted attempts");
        await prisma.sellerPushJob.deleteMany({ where });
      } else {
        await prisma.sellerPushJob.updateMany({
          where, data: { due: new Date(Date.now() + 60000 * 2 ** (attempts - 1)) },
        });
      }
    }
  }));
  return jobs.length;
}
