import { revalidatePath, revalidateTag } from "next/cache";
import { getAuthUserFromClerk } from "@/lib/auth";
import { AccountDeactivatedError } from "@/lib/http";
import { MAX_WORK_PHOTOS_PER_SELLER } from "@/lib/media";
import { prisma } from "@/lib/prisma";
import { storageObjectExists } from "@/lib/storage";
import { createWorkPhotosHandler, WorkPhotoCapReachedError } from "./handler";

const handler = createWorkPhotosHandler({
  getAuthUser: getAuthUserFromClerk,
  getSellerStorefront: async (clerkUserId) => {
    const user = await prisma.user.findUnique({
      where: { clerkUserId },
      select: {
        deletedAt: true,
        storefront: {
          select: { id: true, userId: true, slug: true, isActive: true },
        },
      },
    });
    if (user?.deletedAt) {
      throw new AccountDeactivatedError();
    }
    return user?.storefront ?? null;
  },
  listWorkPhotos: (storefrontId) =>
    prisma.workPhoto.findMany({
      where: { storefrontId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        imageKey: true,
        caption: true,
        isHidden: true,
        createdAt: true,
      },
    }),
  storageObjectExists,
  createWorkPhotoWithCapCheck: (input) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT id FROM "storefronts" WHERE id = ${input.storefrontId} FOR UPDATE
      `;
      const duplicate = await tx.workPhoto.findFirst({
        where: { imageKey: input.imageKey },
        select: { id: true },
      });
      if (duplicate) throw new WorkPhotoCapReachedError("This photo has already been added");
      const totalCount = await tx.workPhoto.count({
        where: { storefrontId: input.storefrontId },
      });
      if (totalCount >= MAX_WORK_PHOTOS_PER_SELLER) {
        throw new WorkPhotoCapReachedError();
      }
      return tx.workPhoto.create({
        data: input,
        select: {
          id: true,
          imageKey: true,
          caption: true,
          isHidden: true,
          createdAt: true,
        },
      });
    }),
  revalidateStore: (slug) => {
    revalidateTag(`store-${slug}`, { expire: 0 });
    revalidatePath(`/store/${slug}`);
  },
});

export const GET = handler.GET;
export const POST = handler.POST;
