import { revalidatePath, revalidateTag } from "next/cache";
import { getAuthUserFromClerk } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { removeGalleryMedia } from "@/lib/storage";
import { createWorkPhotoItemHandler } from "./handler";

const itemHandler = createWorkPhotoItemHandler({
  getAuthUser: getAuthUserFromClerk,
  getWorkPhotoWithStore: (id) =>
    prisma.workPhoto.findUnique({
      where: { id },
      select: {
        id: true,
        imageKey: true,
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
  deleteWorkPhoto: async (id) => {
    await prisma.workPhoto.delete({ where: { id, mediaSyncPending: false } });
  },
  isImageKeyReferenced: async (key, excludeWorkPhotoId) => {
    const [prodCount, workCount, storeCount] = await Promise.all([
      prisma.product.count({
        where: { imageKey: key, deletedAt: null },
      }),
      prisma.workPhoto.count({
        where: { imageKey: key, id: { not: excludeWorkPhotoId } },
      }),
      prisma.storefront.count({ where: { coverImageKey: key } }),
    ]);
    return prodCount + workCount + storeCount > 0;
  },
  removeFromStorage: removeGalleryMedia,
  revalidateStore: (slug) => {
    revalidateTag(`store-${slug}`, { expire: 0 });
    revalidatePath(`/store/${slug}`);
  },
});

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return itemHandler.DELETE(request, id);
}
