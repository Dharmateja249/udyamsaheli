import { getVerificationTarget } from "../target";
import { getAuthUserFromClerk } from "@/lib/auth";
import { WHATSAPP_VERIFICATION_CONFIG } from "@/lib/domain";
import { prisma } from "@/lib/prisma";
import { consumeAtomicRateLimit } from "@/lib/rate-limit";
import { sendTwilioWhatsAppMessage } from "@/lib/whatsapp";
import { createWhatsAppSendHandler } from "../handler";

const DAY_SECONDS = 24 * 60 * 60;

export const POST = createWhatsAppSendHandler({
  hmacSecret: process.env.WHATSAPP_HMAC_SECRET,
  getAuthUser: getAuthUserFromClerk,
  getStorefrontByClerkId: getVerificationTarget,
  isNumberClaimedByOther: async (phoneE164, excludeStorefrontId) => {
    const claimed = await prisma.storefront.findFirst({
      where: {
        whatsappNumber: phoneE164,
        id: { not: excludeStorefrontId },
      },
      select: { id: true },
    });
    return claimed !== null;
  },
  consumeSendQuota: async (storefrontId, phoneE164) => {
    const storeAllowed = await consumeAtomicRateLimit({
      key: `wa_verify:${storefrontId}`,
      limit: WHATSAPP_VERIFICATION_CONFIG.DAILY_SEND_LIMIT,
      windowSeconds: DAY_SECONDS,
    });
    if (!storeAllowed) return false;

    return consumeAtomicRateLimit({
      key: `wa_dest:${phoneE164}`,
      limit: WHATSAPP_VERIFICATION_CONFIG.DAILY_SEND_LIMIT,
      windowSeconds: DAY_SECONDS,
    });
  },
  storePendingCode: async (input) => {
    if (input.storefrontId.startsWith("seller:")) {
      await prisma.user.update({
        where: { id: input.storefrontId.slice(7), deletedAt: null, storefront: null },
        data: {
          pendingWhatsappNumber: input.pendingWhatsappNumber,
          whatsappCodeHash: input.whatsappCodeHash,
          whatsappCodeExpiresAt: input.whatsappCodeExpiresAt,
          whatsappCodeAttempts: 0,
        },
      });
      return;
    }
    await prisma.storefront.update({
      where: { id: input.storefrontId, isActive: true },
      data: {
        pendingWhatsappNumber: input.pendingWhatsappNumber,
        whatsappCodeHash: input.whatsappCodeHash,
        whatsappCodeExpiresAt: input.whatsappCodeExpiresAt,
        whatsappCodeAttempts: 0,
      },
    });
  },
  sendWhatsAppCode: async (phoneE164, code) => {
    await sendTwilioWhatsAppMessage({
      toPhoneE164: phoneE164,
      template: { kind: "verification", code },
      body: `UdyamSaheli verification code: ${code}. Valid for 10 minutes.`,
    });
  },
});
