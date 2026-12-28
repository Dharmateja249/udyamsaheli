import { TwilioDeliveryError } from "@/lib/whatsapp";
import { receivedChallenge, trialSender, verificationText } from "@/lib/whatsapp-trial";
import { randomBytes, randomInt } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthUser } from "@/lib/auth";
import {
  hashSixDigitCode,
  normalizeIndianPhone,
  verifyConstantTimeSecret,
  WHATSAPP_VERIFICATION_CONFIG,
} from "@/lib/domain";
import { toStructuredErrorResponse } from "@/lib/http";

const SendSchema = z.object({
  whatsappNumber: z.string().trim().min(10).max(20),
});

const VerifySchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit verification code"),
});

export interface ClaimedVerifyState {
  status: "CLAIMED" | "LOCKED" | "EXPIRED" | "NO_PENDING";
  pendingWhatsappNumber?: string;
  whatsappCodeHash?: string;
}

export function createWhatsAppSendHandler(deps: {
  hmacSecret: string | undefined;
  getAuthUser: () => Promise<AuthUser | null>;
  getStorefrontByClerkId: (clerkUserId: string) => Promise<{
    id: string;
    whatsappNumber: string | null;
    isActive?: boolean;
  } | null>;
  isNumberClaimedByOther?: (phoneE164: string, excludeStorefrontId: string) => Promise<boolean>;
  consumeSendQuota: (storefrontId: string, phoneE164: string) => Promise<boolean>;
  storePendingCode: (input: {
    storefrontId: string;
    pendingWhatsappNumber: string;
    whatsappCodeHash: string;
    whatsappCodeExpiresAt: Date;
  }) => Promise<void>;
  sendWhatsAppCode: (phoneE164: string, code: string) => Promise<void>;
  generateCode?: () => string;
}) {
  return async function POST(request: Request) {
    if (!deps.hmacSecret) {
      return NextResponse.json(
        { error: "WHATSAPP_HMAC_SECRET is not configured" },
        { status: 500 }
      );
    }

    try {
      const authUser = await deps.getAuthUser();
      if (!authUser) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      }

      const storefront = await deps.getStorefrontByClerkId(authUser.clerkUserId);
      if (!storefront) {
        return NextResponse.json(
          { error: "Please reload your account and try again." },
          { status: 400 }
        );
      }
      if (storefront.isActive === false) {
        return NextResponse.json(
          { error: "Storefront has been deactivated" },
          { status: 403 }
        );
      }

      let rawJson: unknown;
      try {
        rawJson = await request.json();
      } catch {
        return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
      }

      const parsed = SendSchema.safeParse(rawJson);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message || "Invalid WhatsApp number" },
          { status: 400 }
        );
      }

      let normalizedPhone: string;
      try {
        normalizedPhone = normalizeIndianPhone(parsed.data.whatsappNumber);
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? err.message : "Invalid Indian mobile number" },
          { status: 400 }
        );
      }

      if (
        deps.isNumberClaimedByOther &&
        (await deps.isNumberClaimedByOther(normalizedPhone, storefront.id))
      ) {
        return NextResponse.json(
          { error: "This WhatsApp number is already registered to another shop." },
          { status: 409 }
        );
      }

      const sender = trialSender();
      // A missing trial template is a configuration failure, not a seller attempt.
      if (!sender && process.env.NODE_ENV === "development" && process.env.TWILIO_VERIFY_SANDBOX_TWO_FIELDS === "true"
        && !process.env.TWILIO_VERIFY_CONTENT_SID?.trim()) {
        return NextResponse.json({
          error: "Configure the Twilio verification template (21654) before requesting another code.",
        }, { status: 503 });
      }
      const allowed = await deps.consumeSendQuota(storefront.id, normalizedPhone);
      if (!allowed) {
        return NextResponse.json(
          { error: "Daily verification code limit reached. Please try again tomorrow." },
          { status: 429 }
        );
      }

      const code = sender ? randomBytes(16).toString("hex") : deps.generateCode
        ? deps.generateCode()
        : String(randomInt(100000, 1000000));
      const codeHash = hashSixDigitCode(code, storefront.id, deps.hmacSecret);
      const expiresAt = new Date(Date.now() + WHATSAPP_VERIFICATION_CONFIG.CODE_TTL_MS);

      // Dispatch WhatsApp message before overwriting an existing active pending hash
      if (!sender) await deps.sendWhatsAppCode(normalizedPhone, code);

      await deps.storePendingCode({
        storefrontId: storefront.id,
        pendingWhatsappNumber: normalizedPhone,
        whatsappCodeHash: codeHash,
        whatsappCodeExpiresAt: expiresAt,
      });

      return NextResponse.json(
        {
          ok: true, pendingWhatsappNumber: normalizedPhone, expiresAt,
          ...(sender ? { trial: { sender, challenge: code, text: verificationText(code) } } : {}),
        },
        { status: 200, headers: { "Cache-Control": "private, no-store" } }
      );
    } catch (err) {
      if (err instanceof TwilioDeliveryError) {
        console.warn("WhatsApp verification dispatch failed", { code: err.code });
        if (err.code === 21654) {
          return NextResponse.json({
            error: "WhatsApp verification is unavailable. The shop platform needs a Twilio verification template (21654).",
          }, { status: 503 });
        }
      }
      return toStructuredErrorResponse(
        err,
        "Unable to send WhatsApp verification code right now. Please try again."
      );
    }
  };
}

export function createWhatsAppVerifyHandler(deps: {
  hmacSecret: string | undefined;
  getAuthUser: () => Promise<AuthUser | null>;
  getStorefrontByClerkId: (clerkUserId: string) => Promise<{
    id: string;
    isActive?: boolean;
  } | null>;
  claimAttempt: (storefrontId: string) => Promise<ClaimedVerifyState>;
  activateVerifiedNumber: (storefrontId: string, whatsappNumber: string, challengeHash: string) => Promise<unknown>;
}) {
  return async function POST(request: Request) {
    if (!deps.hmacSecret) {
      return NextResponse.json(
        { error: "WHATSAPP_HMAC_SECRET is not configured" },
        { status: 500 }
      );
    }

    try {
      const authUser = await deps.getAuthUser();
      if (!authUser) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      }

      const storefront = await deps.getStorefrontByClerkId(authUser.clerkUserId);
      if (!storefront) {
        return NextResponse.json({ error: "Storefront not found" }, { status: 404 });
      }
      if (storefront.isActive === false) {
        return NextResponse.json(
          { error: "Storefront has been deactivated" },
          { status: 403 }
        );
      }

      let rawJson: unknown;
      try {
        rawJson = await request.json();
      } catch {
        return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
      }

      const inbound = Boolean(trialSender());
      const parsed = inbound
        ? z.object({ code: z.string().regex(/^[a-f0-9]{32}$/) }).safeParse(rawJson)
        : VerifySchema.safeParse(rawJson);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message || "Invalid code" },
          { status: 400 }
        );
      }

      // Atomically claim and increment attempt counter BEFORE evaluating the HMAC hash
      const claim = await deps.claimAttempt(storefront.id);

      if (claim.status === "NO_PENDING") {
        return NextResponse.json(
          { error: "No pending verification code found. Request a new code." },
          { status: 400 }
        );
      }
      if (claim.status === "LOCKED") {
        return NextResponse.json(
          { error: "Too many wrong attempts. Please request a new code." },
          { status: 429 }
        );
      }
      if (claim.status === "EXPIRED") {
        return NextResponse.json(
          { error: "Verification code expired. Please request a new code." },
          { status: 400 }
        );
      }
      if (!claim.pendingWhatsappNumber || !claim.whatsappCodeHash) {
        return NextResponse.json(
          { error: "No pending verification code found. Request a new code." },
          { status: 400 }
        );
      }

      const candidateHash = hashSixDigitCode(
        parsed.data.code,
        storefront.id,
        deps.hmacSecret
      );

      if (!verifyConstantTimeSecret(candidateHash, claim.whatsappCodeHash)) {
        return NextResponse.json({ error: "Incorrect verification code" }, { status: 400 });
      }

      try {
        if (inbound && !(await receivedChallenge(claim.pendingWhatsappNumber, parsed.data.code))) {
          return NextResponse.json({ error: "WhatsApp message not received yet.", waiting: true }, { status: 409 });
        }
        const updated = await deps.activateVerifiedNumber(
          storefront.id,
          claim.pendingWhatsappNumber,
          claim.whatsappCodeHash
        );
        return NextResponse.json({ ok: true, storefront: updated }, { status: 200 });
      } catch (err: unknown) {
        const code =
          typeof err === "object" && err !== null && "code" in err
            ? (err as { code?: string }).code
            : undefined;
        if (code === "P2025") {
          return NextResponse.json({ error: "Verification changed or expired. Request a new code." }, { status: 409 });
        }
        if (code === "P2002") {
          return NextResponse.json(
            { error: "This WhatsApp number is already registered to another shop." },
            { status: 409 }
          );
        }
        throw err;
      }
    } catch (err) {
      return toStructuredErrorResponse(err);
    }
  };
}
