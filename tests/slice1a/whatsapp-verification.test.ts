import { describe, expect, it, vi } from "vitest";
import { hashSixDigitCode } from "@/lib/domain";
import {
  createWhatsAppSendHandler,
  createWhatsAppVerifyHandler,
} from "@/app/api/v1/storefronts/me/whatsapp/handler";

const HMAC_SECRET = "test-hmac-secret-32-bytes-long-123";

describe("2-Step WhatsApp Verification & Anti-Squatting", () => {
  it("rate-limits verification code sends via rate_limits", async () => {
    const handler = createWhatsAppSendHandler({
      hmacSecret: HMAC_SECRET,
      getAuthUser: async () => ({ clerkUserId: "clk_1", name: "Meera", verifiedPhone: "+919876543210" }),
      getStorefrontByClerkId: vi.fn().mockResolvedValue({
        id: "sf_1",
        whatsappNumber: null,
      }),
      consumeSendQuota: vi.fn().mockResolvedValue(false),
      storePendingCode: vi.fn(),
      sendWhatsAppCode: vi.fn(),
    });

    const req = new Request("http://localhost/api/v1/storefronts/me/whatsapp/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ whatsappNumber: "9876543210" }),
    });

    const res = await handler(req);
    expect(res.status).toBe(429);
  });

  it("stores pendingWhatsappNumber and HMAC code without overwriting existing verified whatsappNumber", async () => {
    const storePendingCode = vi.fn().mockResolvedValue(undefined);
    const sendWhatsAppCode = vi.fn().mockResolvedValue(undefined);

    const handler = createWhatsAppSendHandler({
      hmacSecret: HMAC_SECRET,
      getAuthUser: async () => ({ clerkUserId: "clk_1", name: "Meera", verifiedPhone: "+919876543210" }),
      getStorefrontByClerkId: vi.fn().mockResolvedValue({
        id: "sf_1",
        whatsappNumber: "+919800000001",
      }),
      consumeSendQuota: vi.fn().mockResolvedValue(true),
      storePendingCode,
      sendWhatsAppCode,
      generateCode: () => "654321",
    });

    const req = new Request("http://localhost/api/v1/storefronts/me/whatsapp/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ whatsappNumber: "9876543210" }),
    });

    const res = await handler(req);
    expect(res.status).toBe(200);
    expect(storePendingCode).toHaveBeenCalledWith(
      expect.objectContaining({
        storefrontId: "sf_1",
        pendingWhatsappNumber: "+919876543210",
        whatsappCodeHash: hashSixDigitCode("654321", "sf_1", HMAC_SECRET),
      })
    );
    expect(sendWhatsAppCode).toHaveBeenCalledWith("+919876543210", "654321");
  });

  it("rejects wrong codes, caps at 5 attempts, and promotes verified number cleanly", async () => {
    const validHash = hashSixDigitCode("654321", "sf_1", HMAC_SECRET);
    const activateVerifiedNumber = vi.fn().mockResolvedValue({
      id: "sf_1",
      whatsappNumber: "+919876543210",
    });

    // 1. Wrong code
    const badHandler = createWhatsAppVerifyHandler({
      hmacSecret: HMAC_SECRET,
      getAuthUser: async () => ({ clerkUserId: "clk_1", name: "Meera", verifiedPhone: "+919876543210" }),
      getStorefrontByClerkId: vi.fn().mockResolvedValue({ id: "sf_1", isActive: true }),
      claimAttempt: vi.fn().mockResolvedValue({
        status: "CLAIMED",
        pendingWhatsappNumber: "+919876543210",
        whatsappCodeHash: validHash,
      }),
      activateVerifiedNumber,
    });

    const badRes = await badHandler(
      new Request("http://localhost/api/v1/storefronts/me/whatsapp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "000000" }),
      })
    );
    expect(badRes.status).toBe(400);

    // 2. Max attempts reached
    const lockedHandler = createWhatsAppVerifyHandler({
      hmacSecret: HMAC_SECRET,
      getAuthUser: async () => ({ clerkUserId: "clk_1", name: "Meera", verifiedPhone: "+919876543210" }),
      getStorefrontByClerkId: vi.fn().mockResolvedValue({ id: "sf_1", isActive: true }),
      claimAttempt: vi.fn().mockResolvedValue({ status: "LOCKED" }),
      activateVerifiedNumber,
    });

    const lockedRes = await lockedHandler(
      new Request("http://localhost/api/v1/storefronts/me/whatsapp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "654321" }),
      })
    );
    expect(lockedRes.status).toBe(429);

    // 3. Valid code
    const okRes = await badHandler(
      new Request("http://localhost/api/v1/storefronts/me/whatsapp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "654321" }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(activateVerifiedNumber).toHaveBeenCalledWith("sf_1", "+919876543210", validHash);
    activateVerifiedNumber.mockRejectedValueOnce({ code: "P2025" });
    const superseded = await badHandler(
      new Request("http://localhost/api/v1/storefronts/me/whatsapp/verify", {
        method: "POST",
        body: JSON.stringify({ code: "654321" }),
      })
    );
    expect(superseded.status).toBe(409);
  });

  it("maps duplicate verified whatsappNumber P2002 to 409 conflict message", async () => {
    const validHash = hashSixDigitCode("654321", "sf_1", HMAC_SECRET);
    const handler = createWhatsAppVerifyHandler({
      hmacSecret: HMAC_SECRET,
      getAuthUser: async () => ({ clerkUserId: "clk_1", name: "Meera", verifiedPhone: "+919876543210" }),
      getStorefrontByClerkId: vi.fn().mockResolvedValue({ id: "sf_1", isActive: true }),
      claimAttempt: vi.fn().mockResolvedValue({
        status: "CLAIMED",
        pendingWhatsappNumber: "+919876543210",
        whatsappCodeHash: validHash,
      }),
      activateVerifiedNumber: vi.fn().mockRejectedValue({ code: "P2002" }),
    });

    const res = await handler(
      new Request("http://localhost/api/v1/storefronts/me/whatsapp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "654321" }),
      })
    );

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/already registered/i);
  });
});
