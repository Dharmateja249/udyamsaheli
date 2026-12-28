import { revalidatePath, revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { createClerkWebhookHandler } from "./handler";

export const POST = createClerkWebhookHandler({
  webhookSecret: process.env.CLERK_WEBHOOK_SECRET,
  upsertUser: async ({ clerkUserId, name, loginPhone, eventAt }) => {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({
        where: { clerkUserId },
        select: { id: true, deletedAt: true, lastClerkEventAt: true },
      });

      if (existing?.deletedAt) {
        return; // Never resurrect a soft-deleted user via delayed user.updated
      }
      if (existing?.lastClerkEventAt && existing.lastClerkEventAt > eventAt) {
        return; // Ignore out-of-order stale updates
      }

      await tx.user.upsert({
        where: { clerkUserId },
        create: { clerkUserId, name, loginPhone, lastClerkEventAt: eventAt },
        update: { name, loginPhone, lastClerkEventAt: eventAt },
      });
    });
  },
  deactivateUser: async (clerkUserId, eventAt) => {
    let deactivatedSlug: string | null = null;

    await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({
        where: { clerkUserId },
        include: { storefront: { select: { id: true, slug: true } } },
      });

      if (!existing) {
        // Insert tombstone row so delayed user.created cannot resurrect this deleted user
        await tx.user.create({
          data: {
            clerkUserId,
            name: "",
            loginPhone: null,
            deletedAt: eventAt,
            lastClerkEventAt: eventAt,
          },
        });
        return;
      }

      await tx.user.update({
        where: { id: existing.id },
        data: { deletedAt: eventAt, loginPhone: null, sellerWhatsappNumber: null, sellerVerifiedAt: null, pendingWhatsappNumber: null, whatsappCodeHash: null, whatsappCodeExpiresAt: null, whatsappCodeAttempts: 0, lastClerkEventAt: eventAt },
      });

      if (existing.storefront) {
        deactivatedSlug = existing.storefront.slug;
        await tx.sellerPushSubscription.deleteMany({ where: { storefrontId: existing.storefront.id } });
        await tx.order.updateMany({
          where: { storefrontId: existing.storefront.id },
          data: { whatsappNumberSnapshot: null, upiIdSnapshot: null },
        });
        await tx.storefront.update({
          where: { id: existing.storefront.id },
          data: {
            isActive: false,
            acceptingOrders: false,
            whatsappNumber: null,
            pendingWhatsappNumber: null,
            whatsappVerifiedAt: null,
            whatsappCodeHash: null,
            whatsappCodeExpiresAt: null,
            whatsappCodeAttempts: 0,
          },
        });
      }
    });

    if (deactivatedSlug) {
      revalidateTag(`store-${deactivatedSlug}`, { expire: 0 });
      revalidatePath(`/store/${deactivatedSlug}`);
    }
  },
});
