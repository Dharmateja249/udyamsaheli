import { revalidatePath, revalidateTag } from "next/cache";
import { syncGalleryVisibility } from "@/lib/gallery-moderation";
import { isAdminClerkId } from "@/lib/admin";
import { getAuthUserFromClerk } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createAdminReportItemHandler } from "./handler";

const itemHandler = createAdminReportItemHandler({
  getAuthUser: getAuthUserFromClerk,
  isAdmin: (clerkUserId) => isAdminClerkId(clerkUserId),
  getReportById: (id) =>
    prisma.report.findUnique({
      where: { id },
      select: {
        id: true,
        targetType: true,
        targetId: true,
        status: true,
      },
    }),
  getStorefrontById: (id) =>
    prisma.storefront.findUnique({
      where: { id },
      select: { id: true, slug: true, isActive: true },
    }),
  getUserWithStorefrontById: (id) =>
    prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        storefront: {
          select: { id: true, slug: true, isActive: true },
        },
      },
    }),
  getWorkPhotoById: (id) =>
    prisma.workPhoto.findUnique({
      where: { id },
      select: {
        id: true,
        storefrontId: true,
        isHidden: true,
        storefront: {
          select: { id: true, slug: true },
        },
      },
    }),
  applyModeration: async (input) => {
    const result = await prisma.$transaction(async (tx) => {
      const moderatedWorkPhoto =
        input.workPhotoId && input.isHidden !== undefined
          ? await tx.workPhoto.update({
              where: { id: input.workPhotoId },
              data: { isHidden: input.isHidden, mediaSyncPending: true },
              select: { id: true, isHidden: true },
            })
          : null;

      const moderatedStorefront =
        input.storefrontId && input.storefrontActive !== undefined
          ? await tx.storefront.update({
              where: { id: input.storefrontId },
              data: { isActive: input.storefrontActive },
              select: { id: true, slug: true, isActive: true },
            })
          : null;

      const reportSelect = {
        id: true,
        reporterId: true,
        targetType: true,
        targetId: true,
        reason: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      };

      const report = input.status
        ? await tx.report.update({
            where: { id: input.reportId },
            data: { status: input.status },
            select: reportSelect,
          })
        : await tx.report.findUniqueOrThrow({
            where: { id: input.reportId },
            select: reportSelect,
          });

      return {
        report,
        moderatedWorkPhoto,
        moderatedStorefront,
      };
    });
    if (result.moderatedWorkPhoto) {
      await syncGalleryVisibility(result.moderatedWorkPhoto.id).catch(() => {
        console.warn("Gallery moderation pending storage retry", result.moderatedWorkPhoto?.id);
        Object.assign(result.moderatedWorkPhoto!, { mediaSyncPending: true });
      });
    }
    return result;
  },
  revalidateStore: (slug) => {
    revalidateTag(`store-${slug}`, { expire: 0 });
    revalidatePath(`/store/${slug}`);
  },
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return itemHandler.PATCH(request, id);
}
