import { revalidatePath, revalidateTag } from "next/cache";
import { getAuthUserFromClerk } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { removeFromSupabaseStorage, storageObjectExists } from "@/lib/storage";
import { createProductItemHandler } from "../handler";

const itemHandler = createProductItemHandler({
  getAuthUser: getAuthUserFromClerk,
  getProductWithStore: (id) =>
    prisma.product.findUnique({
      where: { id },
      select: {
        id: true,
        imageKey: true,
        deletedAt: true,
        storefront: {
          select: {
            id: true,
            userId: true,
            slug: true,
            isActive: true,
            user: { select: { clerkUserId: true, deletedAt: true } },
          },
        },
      },
    }),
  storageObjectExists,
  isImageKeyReferenced: async (key, excludeProductId) => {
    const [prodCount, workCount, storeCount] = await Promise.all([
      prisma.product.count({
        where: { imageKey: key, deletedAt: null, id: { not: excludeProductId } },
      }),
      prisma.workPhoto.count({ where: { imageKey: key } }),
      prisma.storefront.count({ where: { coverImageKey: key } }),
    ]);
    return prodCount + workCount + storeCount > 0;
  },
  hasHistoricalOrders: async (productId) => {
    const count = await prisma.orderItem.count({ where: { productId } });
    return count > 0;
  },
  updateProduct: (id, data) =>
    prisma.product.update({
      where: { id },
      data,
    }),
  softDeleteProduct: async (id) => {
    await prisma.product.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  },
  removeFromStorage: removeFromSupabaseStorage,
  revalidateStore: (slug) => {
    revalidateTag(`store-${slug}`, { expire: 0 });
    revalidatePath(`/store/${slug}`);
  },
});

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return itemHandler.PUT(request, id);
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return itemHandler.DELETE(request, id);
}
