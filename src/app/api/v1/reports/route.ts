import { getAuthUserFromClerk, upsertUserFromAuth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { consumeAtomicRateLimit } from "@/lib/rate-limit";
import { notifyAdminOnReport } from "@/lib/report-notify";
import { createReportsHandler } from "./handler";

const handler = createReportsHandler({
  getAuthUser: getAuthUserFromClerk,
  upsertUser: upsertUserFromAuth,
  consumeReportQuota: (userId) =>
    consumeAtomicRateLimit({
      key: `report:${userId}`,
      limit: 20,
      windowSeconds: 3600,
    }),
  targetExists: async (targetType, targetId) => {
    if (targetType === "STOREFRONT") {
      const store = await prisma.storefront.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      return Boolean(store);
    }
    const user = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true },
    });
    return Boolean(user);
  },
  createReport: (input) =>
    prisma.report.create({
      data: input,
      select: {
        id: true,
        reporterId: true,
        targetType: true,
        targetId: true,
        reason: true,
        status: true,
        createdAt: true,
      },
    }),
  notifyAdminOnReport,
});

export const POST = handler.POST;
