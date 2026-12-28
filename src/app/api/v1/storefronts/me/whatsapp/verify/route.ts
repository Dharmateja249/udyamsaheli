import { getVerificationTarget } from "../target";
import { getAuthUserFromClerk } from "@/lib/auth";
import { WHATSAPP_VERIFICATION_CONFIG } from "@/lib/domain";
import { prisma } from "@/lib/prisma";
import { createWhatsAppVerifyHandler } from "../handler";

export const POST = createWhatsAppVerifyHandler({
  hmacSecret: process.env.WHATSAPP_HMAC_SECRET,
  getAuthUser: getAuthUserFromClerk,
  getStorefrontByClerkId: getVerificationTarget,
  claimAttempt: async (storefrontId) => {
    if (storefrontId.startsWith("seller:")) {
      const id = storefrontId.slice(7);
      const [row] = await prisma.$queryRaw<Array<{ pendingWhatsappNumber: string; whatsappCodeHash: string }>>`
        UPDATE "users" SET "whatsappCodeAttempts" = "whatsappCodeAttempts" + 1
        WHERE "id" = ${id} AND "deletedAt" IS NULL
          AND "pendingWhatsappNumber" IS NOT NULL AND "whatsappCodeHash" IS NOT NULL
          AND "whatsappCodeExpiresAt" > NOW()
          AND "whatsappCodeAttempts" < ${WHATSAPP_VERIFICATION_CONFIG.MAX_ATTEMPTS}
        RETURNING "pendingWhatsappNumber", "whatsappCodeHash"
      `;
      if (row) return { status: "CLAIMED", ...row };
      const state = await prisma.user.findUnique({
        where: { id }, select: { whatsappCodeHash: true, whatsappCodeAttempts: true },
      });
      if (!state?.whatsappCodeHash) return { status: "NO_PENDING" };
      return { status: state.whatsappCodeAttempts >= WHATSAPP_VERIFICATION_CONFIG.MAX_ATTEMPTS ? "LOCKED" : "EXPIRED" };
    }
    const claimed = await prisma.$queryRaw<
      Array<{
        pendingWhatsappNumber: string | null;
        whatsappCodeHash: string | null;
      }>
    >`
      UPDATE "storefronts"
      SET "whatsappCodeAttempts" = "whatsappCodeAttempts" + 1,
          "updatedAt" = NOW()
      WHERE "id" = ${storefrontId}
        AND "isActive" = TRUE
        AND "pendingWhatsappNumber" IS NOT NULL
        AND "whatsappCodeHash" IS NOT NULL
        AND "whatsappCodeExpiresAt" > NOW()
        AND "whatsappCodeAttempts" < ${WHATSAPP_VERIFICATION_CONFIG.MAX_ATTEMPTS}
      RETURNING "pendingWhatsappNumber", "whatsappCodeHash";
    `;

    if (claimed.length > 0 && claimed[0].pendingWhatsappNumber && claimed[0].whatsappCodeHash) {
      return {
        status: "CLAIMED",
        pendingWhatsappNumber: claimed[0].pendingWhatsappNumber,
        whatsappCodeHash: claimed[0].whatsappCodeHash,
      };
    }

    const row = await prisma.storefront.findUnique({
      where: { id: storefrontId },
      select: {
        pendingWhatsappNumber: true,
        whatsappCodeHash: true,
        whatsappCodeExpiresAt: true,
        whatsappCodeAttempts: true,
      },
    });

    if (!row?.pendingWhatsappNumber || !row.whatsappCodeHash || !row.whatsappCodeExpiresAt) {
      return { status: "NO_PENDING" };
    }
    if (row.whatsappCodeAttempts >= WHATSAPP_VERIFICATION_CONFIG.MAX_ATTEMPTS) {
      return { status: "LOCKED" };
    }
    return { status: "EXPIRED" };
  },
  activateVerifiedNumber: async (storefrontId, whatsappNumber, challengeHash) => {
    if (storefrontId.startsWith("seller:")) {
      const user = await prisma.user.update({
        where: {
          id: storefrontId.slice(7), deletedAt: null, storefront: null,
          pendingWhatsappNumber: whatsappNumber, whatsappCodeHash: challengeHash,
          whatsappCodeExpiresAt: { gt: new Date() },
        },
        data: {
          sellerWhatsappNumber: whatsappNumber, sellerVerifiedAt: new Date(),
          pendingWhatsappNumber: null, whatsappCodeHash: null,
          whatsappCodeExpiresAt: null, whatsappCodeAttempts: 0,
        },
        select: { sellerVerifiedAt: true },
      });
      return { whatsappNumber, whatsappVerifiedAt: user.sellerVerifiedAt };
    }
    return prisma.storefront.update({
      where: {
        id: storefrontId,
        isActive: true,
        pendingWhatsappNumber: whatsappNumber,
        whatsappCodeHash: challengeHash,
        whatsappCodeExpiresAt: { gt: new Date() },
      },
      data: {
        whatsappNumber,
        whatsappVerifiedAt: new Date(),
        pendingWhatsappNumber: null,
        whatsappCodeHash: null,
        whatsappCodeExpiresAt: null,
        whatsappCodeAttempts: 0,
      },
      select: {
        id: true,
        whatsappNumber: true,
        whatsappVerifiedAt: true,
      },
    });
  },
});
