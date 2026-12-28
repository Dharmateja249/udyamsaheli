import { revalidatePath, revalidateTag } from "next/cache";
import { getAuthUserFromClerk, upsertUserFromAuth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { removeFromSupabaseStorage, storageObjectExists } from "@/lib/storage";
import { createStorefrontMeHandler } from "./handler";

export const PUT = createStorefrontMeHandler({
  getAuthUser: getAuthUserFromClerk,
  upsertUser: upsertUserFromAuth,
  getStorefrontByUserId: (userId) =>
    prisma.storefront.findUnique({
      where: { userId },
      select: {
        id: true,
        slug: true,
        isActive: true,
        whatsappVerifiedAt: true,
        coverImageKey: true,
      },
    }),
  findAvailableSlug: async (baseSlug) => {
    let candidate = baseSlug;
    let suffix = 2;
    while (
      await prisma.storefront.findUnique({
        where: { slug: candidate },
        select: { id: true },
      })
    ) {
      candidate = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  },
  storageObjectExists,
  isImageKeyReferenced: async (key, excludeStorefrontId) => {
    const [prodCount, workCount, storeCount] = await Promise.all([
      prisma.product.count({ where: { imageKey: key } }),
      prisma.workPhoto.count({ where: { imageKey: key } }),
      prisma.storefront.count({
        where: {
          coverImageKey: key,
          ...(excludeStorefrontId ? { id: { not: excludeStorefrontId } } : {}),
        },
      }),
    ]);
    return prodCount + workCount + storeCount > 0;
  },
  removeFromStorage: removeFromSupabaseStorage,
  saveStorefront: (input) => prisma.$transaction(async (tx) => {
    if (input.verification) {
      // Consume this exact proof once. A failed insert rolls the claim back.
      await tx.user.update({
        where: {
          id: input.userId, deletedAt: null, storefront: null,
          sellerWhatsappNumber: input.verification.whatsappNumber,
          sellerVerifiedAt: input.verification.whatsappVerifiedAt,
        },
        data: { sellerWhatsappNumber: null, sellerVerifiedAt: null },
      });
    }
    return tx.storefront.upsert({
      where: { userId: input.userId },
      create: {
        ...input.verification,
        userId: input.userId,
        slug: input.slug,
        name: input.name,
        category: input.category,
        locationVisibility: input.locationVisibility,
        locality: input.locality,
        landmark: input.landmark,
        pincode: input.pincode,
        fullAddress: input.fullAddress,
        paymentPolicy: input.paymentPolicy,
        advancePercent: input.advancePercent,
        upiId: input.upiId,
        fssaiNumber: input.fssaiNumber,
        coverImageKey: input.coverImageKey,
        description: input.description,
        pickupEnabled: input.pickupEnabled,
        deliveryFees: input.deliveryFees,
        acceptingOrders: false,
      },
      update: {
        name: input.name,
        category: input.category,
        locationVisibility: input.locationVisibility,
        locality: input.locality,
        landmark: input.landmark,
        pincode: input.pincode,
        fullAddress: input.fullAddress,
        paymentPolicy: input.paymentPolicy,
        advancePercent: input.advancePercent,
        upiId: input.upiId,
        fssaiNumber: input.fssaiNumber,
        coverImageKey: input.coverImageKey,
        description: input.description,
        pickupEnabled: input.pickupEnabled,
        deliveryFees: input.deliveryFees,
        acceptingOrders: input.acceptingOrders,
      },
    });
  }),
  revalidateStore: (slug) => {
    revalidateTag(`store-${slug}`, { expire: 0 });
    revalidatePath(`/store/${slug}`);
  },
});
