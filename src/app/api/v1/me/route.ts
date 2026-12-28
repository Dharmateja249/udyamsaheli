import { getAuthUserFromClerk, upsertUserFromAuth } from "@/lib/auth";
import { sellerVerification } from "@/lib/domain";
import { prisma } from "@/lib/prisma";
import { createMeHandler } from "./handler";

export const GET = createMeHandler({
  getAuthUser: getAuthUserFromClerk,
  upsertUserAndLoadStorefront: async (authUser) => {
    const user = await upsertUserFromAuth(authUser);
    const storefront = await prisma.storefront.findUnique({
      where: { userId: user.id },
      select: {
        id: true,
        slug: true,
        name: true,
        category: true,
        locationVisibility: true,
        locality: true,
        landmark: true,
        pincode: true,
        fullAddress: true,
        whatsappNumber: true,
        whatsappVerifiedAt: true,
        pendingWhatsappNumber: true,
        pickupEnabled: true,
        deliveryFees: true,
        acceptingOrders: true,
        acceptsBulkOrders: true,
        bulkOrderNote: true,
        paymentPolicy: true,
        advancePercent: true,
        upiId: true,
        fssaiNumber: true,
        coverImageKey: true,
        description: true,
        isActive: true,
        products: {
          where: { deletedAt: null },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            title: true,
            description: true,
            pricePaise: true,
            unit: true,
            imageKey: true,
            inStock: true,
            isMadeToOrder: true,
            createdAt: true,
          },
        },
      },
    });
    return {
      user: { id: user.id, name: user.name, loginPhone: user.loginPhone },
      sellerVerification: storefront ? null : sellerVerification(user),
      storefront,
    };
  },
});
