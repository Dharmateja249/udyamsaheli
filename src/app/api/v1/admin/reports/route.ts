import { isAdminClerkId } from "@/lib/admin";
import { getAuthUserFromClerk } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createAdminReportsHandler } from "./handler";

const storefrontSelect = {
  id: true,
  slug: true,
  name: true,
  isActive: true,
  workPhotos: {
    orderBy: { createdAt: "desc" as const },
    select: {
      id: true,
      imageKey: true,
      caption: true,
      isHidden: true,
      createdAt: true,
    },
  },
};

const handler = createAdminReportsHandler({
  getAuthUser: getAuthUserFromClerk,
  isAdmin: (clerkUserId) => isAdminClerkId(clerkUserId),
  listReports: async (status) => {
    const reports = await prisma.report.findMany({
      where: status ? { status } : undefined,
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      take: 100,
      select: {
        id: true,
        reporterId: true,
        targetType: true,
        targetId: true,
        reason: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        reporter: { select: { id: true, name: true } },
      },
    });

    const storefrontIds = Array.from(
      new Set(
        reports
          .filter((r) => r.targetType === "STOREFRONT")
          .map((r) => r.targetId)
      )
    );
    const userIds = Array.from(
      new Set(
        reports.filter((r) => r.targetType === "USER").map((r) => r.targetId)
      )
    );

    const [storefronts, users] = await Promise.all([
      storefrontIds.length > 0
        ? prisma.storefront.findMany({
            where: { id: { in: storefrontIds } },
            select: storefrontSelect,
          })
        : Promise.resolve([]),
      userIds.length > 0
        ? prisma.user.findMany({
            where: { id: { in: userIds } },
            select: {
              id: true,
              name: true,
              deletedAt: true,
              storefront: { select: storefrontSelect },
            },
          })
        : Promise.resolve([]),
    ]);

    const storefrontById = new Map(storefronts.map((s) => [s.id, s]));
    const userById = new Map(users.map((u) => [u.id, u]));

    return reports.map((report) => {
      if (report.targetType === "STOREFRONT") {
        return {
          ...report,
          targetStorefront: storefrontById.get(report.targetId) ?? null,
          targetUser: null,
        };
      }
      const targetUser = userById.get(report.targetId) ?? null;
      return {
        ...report,
        targetStorefront: targetUser?.storefront ?? null,
        targetUser,
      };
    });
  },
});

export const GET = handler.GET;
