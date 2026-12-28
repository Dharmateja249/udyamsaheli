import { revalidatePath, revalidateTag } from "next/cache";
import { getAuthUserFromClerk } from "@/lib/auth";
import { MAX_PRODUCTS_PER_SELLER } from "@/lib/media";
import { prisma } from "@/lib/prisma";
import { storageObjectExists } from "@/lib/storage";
import { createProductHandler, ProductCapReachedError } from "./handler";

export const POST = createProductHandler({
  getAuthUser: getAuthUserFromClerk,
  getSellerStorefront: (clerkUserId) =>
    prisma.storefront.findFirst({
      where: {
        isActive: true,
        user: { clerkUserId, deletedAt: null },
      },
      select: { id: true, userId: true, slug: true, isActive: true },
    }),
  storageObjectExists,
  insertProduct: (input) => prisma.product.create({ data: input }),
  createProductWithCapCheck: (input) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT id FROM "storefronts" WHERE id = ${input.storefrontId} FOR UPDATE
      `;
      const activeCount = await tx.product.count({
        where: { storefrontId: input.storefrontId, deletedAt: null },
      });
      if (activeCount >= MAX_PRODUCTS_PER_SELLER) {
        throw new ProductCapReachedError();
      }
      return tx.product.create({ data: input });
    }),
  revalidateStore: (slug) => {
    revalidateTag(`store-${slug}`, { expire: 0 });
    revalidatePath(`/store/${slug}`);
  },
});
