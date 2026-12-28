import { auth, currentUser } from "@clerk/nextjs/server";
import { assertAuthBypassSafe } from "@/lib/guards";
import { normalizeIndianPhone } from "@/lib/domain";
import { AccountDeactivatedError } from "@/lib/http";
import { prisma } from "@/lib/prisma";

export interface AuthUser {
  clerkUserId: string;
  name: string;
  verifiedPhone: string | null;
}

export async function getAuthUserFromClerk(): Promise<AuthUser | null> {
  assertAuthBypassSafe(process.env);

  if (
    process.env.NODE_ENV === "test" &&
    process.env.ALLOW_TEST_AUTH_BYPASS === "true" &&
    process.env.TEST_AUTH_CLERK_ID
  ) {
    return {
      clerkUserId: process.env.TEST_AUTH_CLERK_ID,
      name: process.env.TEST_AUTH_NAME || "Test User",
      verifiedPhone: process.env.TEST_AUTH_PHONE || "+919876543210",
    };
  }

  const session = await auth();
  if (!session.userId) return null;

  const user = await currentUser();
  if (!user) return null;

  const primaryPhone =
    user.phoneNumbers.find((p) => p.id === user.primaryPhoneNumberId) ??
    user.phoneNumbers[0];

  let verifiedPhone: string | null = null;
  if (primaryPhone && primaryPhone.verification?.status === "verified") {
    try {
      verifiedPhone = normalizeIndianPhone(primaryPhone.phoneNumber);
    } catch {
      verifiedPhone = null;
    }
  }

  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return {
    clerkUserId: user.id,
    name: name || "Saheli Member",
    verifiedPhone,
  };
}

export async function upsertUserFromAuth(authUser: AuthUser) {
  const existing = await prisma.user.findUnique({
    where: { clerkUserId: authUser.clerkUserId },
    select: { id: true, deletedAt: true },
  });

  if (existing?.deletedAt) {
    throw new AccountDeactivatedError();
  }

  return prisma.user.upsert({
    where: { clerkUserId: authUser.clerkUserId },
    create: {
      clerkUserId: authUser.clerkUserId,
      name: authUser.name,
      loginPhone: authUser.verifiedPhone,
    },
    update: {
      name: authUser.name || undefined,
      loginPhone: authUser.verifiedPhone,
    },
  });
}
