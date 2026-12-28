import { prisma } from "@/lib/prisma";

// Preserve existing shop challenges and bind pre-shop challenges to the signed-in user.
export async function getVerificationTarget(clerkUserId: string) {
  const user = await prisma.user.findFirst({
    where: { clerkUserId, deletedAt: null },
    select: { id: true, storefront: { select: { id: true, isActive: true, whatsappNumber: true } } },
  });
  if (!user) return null;
  return user.storefront ?? { id: "seller:" + user.id, whatsappNumber: null, isActive: true };
}
