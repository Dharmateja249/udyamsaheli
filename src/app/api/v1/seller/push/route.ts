import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { orderSummary, pushKeys, validPushEndpoint } from "@/lib/order-push";

const endpoint = z.string().max(2000).refine(validPushEndpoint);
const subscription = z.object({
  endpoint,
  keys: z.object({
    auth: z.string().regex(/^[\w-]{22}$/),
    p256dh: z.string().regex(/^B[\w-]{86}$/),
  }),
  locale: z.enum(["en", "hi"]),
});

async function currentSeller() {
  const { userId, sessionId } = await auth();
  if (!userId || !sessionId) return null;
  const shop = await prisma.storefront.findFirst({
    where: { isActive: true, user: { clerkUserId: userId, deletedAt: null } },
    select: { id: true },
  });
  return shop && { storefrontId: shop.id, sessionId };
}

export async function GET(request: Request) {
  const seller = await currentSeller();
  if (!seller) return new Response(null, { status: 403 });
  const query = new URL(request.url).searchParams;
  const after = query.get("after");
  if (after !== null) {
    const shop = await prisma.storefront.findUniqueOrThrow({
      where: { id: seller.storefrontId }, select: { orderCounter: true },
    });
    const locale = query.get("locale") === "hi" ? "hi" : "en";
    const cursor = after === "now" ? shop.orderCounter : Number(after);
    if (!Number.isSafeInteger(cursor) || cursor < 0) return new Response(null, { status: 400 });
    const orders = cursor >= shop.orderCounter ? [] : await prisma.order.findMany({
      where: {
        storefrontId: seller.storefrontId, status: "PENDING",
        orderNumber: { gt: cursor, lte: shop.orderCounter },
      },
      select: { id: true, orderNumber: true, totalPaise: true, items: { select: { quantity: true } } },
      orderBy: { orderNumber: "asc" }, take: 20,
    });
    return Response.json({
      shop: seller.storefrontId,
      cursor: orders.length === 20 ? orders[19].orderNumber : shop.orderCounter,
      alerts: orders.map(row => ({ ...orderSummary(row, locale), orderId: row.id })),
    }, { headers: { "Cache-Control": "private, no-store" } });
  }
  const keys = pushKeys();
  if (!keys) return new Response(null, { status: 503 });
  const subscriptions = await prisma.sellerPushSubscription.findMany({
    where: seller, select: { p256dh: true },
  });
  return Response.json({ publicKey: keys.publicKey, devices: subscriptions.map(s => s.p256dh) },
    { headers: { "Cache-Control": "private, no-store" } });
}

async function update(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      !request.headers.get("content-type")?.startsWith("application/json")) {
    return new Response(null, { status: 403 });
  }
  const seller = await currentSeller();
  if (!seller) return new Response(null, { status: 403 });
  const input = subscription.safeParse(await request.json().catch(() => null));
  if (!input.success) return new Response(null, { status: 400 });
  const { endpoint, keys, locale } = input.data;
  if (request.method === "DELETE") {
    await prisma.sellerPushSubscription.deleteMany({
      where: { endpoint, ...seller },
    });
  } else {
    if (!pushKeys()) return new Response(null, { status: 503 });
    const data = { ...seller, ...keys, locale };
    await prisma.sellerPushSubscription.upsert({
      where: { endpoint }, create: { endpoint, ...data }, update: data,
    });
  }
  return new Response(null, { status: 204 });
}

export const PUT = update;
export const DELETE = update;
