import { describe, expect, it } from "vitest";
import {
  buildUpiUri,
  buildWhatsAppUrl,
  calculateOrderSplit,
  canTransitionOrderStatus,
  computePayloadHash,
  formatPaiseToUpiRupees,
  generateSlug,
  hashSixDigitCode,
  normalizeIndianPhone,
  verifyConstantTimeSecret,
} from "@/lib/domain";

describe("Step 0 Domain Helpers", () => {
  describe("calculateOrderSplit", () => {
    it("charges 0 upfront for FULL_ON_PICKUP", () => {
      expect(calculateOrderSplit(25000, "FULL_ON_PICKUP", null)).toEqual({
        upfrontPaise: 0,
        remainingPaise: 25000,
      });
    });

    it("charges full amount upfront for FULL_UPFRONT", () => {
      expect(calculateOrderSplit(25000, "FULL_UPFRONT", null)).toEqual({
        upfrontPaise: 25000,
        remainingPaise: 0,
      });
    });

    it("floors advancePercent and guarantees upfront + remaining === total", () => {
      const split = calculateOrderSplit(1001, "ADVANCE_PERCENT", 33);
      expect(split).toEqual({
        upfrontPaise: 330,
        remainingPaise: 671,
      });
      expect(split.upfrontPaise + split.remainingPaise).toBe(1001);
    });

    it("rejects invalid advancePercent combinations", () => {
      expect(() => calculateOrderSplit(1000, "ADVANCE_PERCENT", null)).toThrow();
      expect(() => calculateOrderSplit(1000, "ADVANCE_PERCENT", 0)).toThrow();
      expect(() => calculateOrderSplit(1000, "ADVANCE_PERCENT", 100)).toThrow();
      expect(() => calculateOrderSplit(1000, "FULL_ON_PICKUP", 20)).toThrow();
    });
  });

  describe("formatPaiseToUpiRupees & buildUpiUri", () => {
    it("formats integer paise to 2-decimal INR rupees", () => {
      expect(formatPaiseToUpiRupees(25000)).toBe("250.00");
      expect(formatPaiseToUpiRupees(5)).toBe("0.05");
      expect(formatPaiseToUpiRupees(1050)).toBe("10.50");
    });

    it("rejects negative or non-integer paise", () => {
      expect(() => formatPaiseToUpiRupees(-1)).toThrow();
      expect(() => formatPaiseToUpiRupees(10.5)).toThrow();
    });

    it("builds a properly encoded UPI URI with order reference", () => {
      const uri = buildUpiUri({
        upiId: "meera@okaxis",
        payeeName: "Meera's Rasoi",
        amountPaise: 28050,
        orderNumber: 42,
      });
      expect(uri.startsWith("upi://pay?")).toBe(true);
      const params = new URLSearchParams(uri.split("?")[1]);
      expect(params.get("pa")).toBe("meera@okaxis");
      expect(params.get("am")).toBe("280.50");
      expect(params.get("cu")).toBe("INR");
      expect(params.get("tn")).toBe("Order #0042");
    });
  });

  describe("normalizeIndianPhone & buildWhatsAppUrl", () => {
    it("normalizes valid Indian mobile numbers to E.164", () => {
      expect(normalizeIndianPhone("9876543210")).toBe("+919876543210");
      expect(normalizeIndianPhone("+91 98765-43210")).toBe("+919876543210");
      expect(normalizeIndianPhone("09876543210")).toBe("+919876543210");
    });

    it("rejects non-Indian or invalid phone numbers", () => {
      expect(() => normalizeIndianPhone("12345")).toThrow();
      expect(() => normalizeIndianPhone("+14155552671")).toThrow();
    });

    it("builds wa.me URL without leading + and with encoded message", () => {
      const url = buildWhatsAppUrl({
        phoneE164: "+919876543210",
        text: "Your order #0042 is accepted!",
      });
      expect(url).toBe(
        "https://wa.me/919876543210?text=Your%20order%20%230042%20is%20accepted!"
      );
    });

    it("rejects empty or too-short phone numbers in buildWhatsAppUrl", () => {
      expect(() => buildWhatsAppUrl({ phoneE164: "", text: "Hi" })).toThrow();
      expect(() => buildWhatsAppUrl({ phoneE164: "123", text: "Hi" })).toThrow();
    });
  });

  describe("generateSlug", () => {
    it("slugifies ASCII shop names cleanly", () => {
      expect(generateSlug("Meera's Homemade Pickles!")).toBe(
        "meeras-homemade-pickles"
      );
    });

    it("provides a non-empty fallback for non-ASCII scripts like Hindi", () => {
      const slug = generateSlug("मीरा की रसोई", "ab12cd");
      expect(slug).toBe("shop-ab12cd");
    });
  });

  describe("canTransitionOrderStatus", () => {
    it("allows customer to cancel only while PENDING or QUOTED", () => {
      expect(canTransitionOrderStatus("PENDING", "CANCELLED", "CUSTOMER")).toBe(true);
      expect(canTransitionOrderStatus("QUOTED", "CANCELLED", "CUSTOMER")).toBe(true);
      expect(canTransitionOrderStatus("ACCEPTED", "CANCELLED", "CUSTOMER")).toBe(false);
      expect(canTransitionOrderStatus("READY", "CANCELLED", "CUSTOMER")).toBe(false);
    });

    it("allows seller lifecycle transitions and prevents terminal edits", () => {
      expect(canTransitionOrderStatus("PENDING", "ACCEPTED", "SELLER")).toBe(true);
      expect(canTransitionOrderStatus("ACCEPTED", "READY", "SELLER")).toBe(true);
      expect(canTransitionOrderStatus("READY", "COMPLETED", "SELLER")).toBe(true);
      expect(canTransitionOrderStatus("READY", "CANCELLED", "SELLER")).toBe(true);
      expect(canTransitionOrderStatus("COMPLETED", "CANCELLED", "SELLER")).toBe(false);
      expect(canTransitionOrderStatus("CANCELLED", "ACCEPTED", "SELLER")).toBe(false);
    });

    it("allows SYSTEM only to expire PENDING or QUOTED orders", () => {
      expect(canTransitionOrderStatus("PENDING", "CANCELLED", "SYSTEM")).toBe(true);
      expect(canTransitionOrderStatus("QUOTED", "CANCELLED", "SYSTEM")).toBe(true);
      expect(canTransitionOrderStatus("ACCEPTED", "CANCELLED", "SYSTEM")).toBe(false);
    });
  });

  describe("computePayloadHash", () => {
    it("produces the same hash regardless of cart item array order", () => {
      const hashA = computePayloadHash({
        storefrontId: "store_1",
        items: [
          { productId: "prod_b", quantity: 1 },
          { productId: "prod_a", quantity: 2 },
        ],
        notes: "Less spicy",
      });
      const hashB = computePayloadHash({
        storefrontId: "store_1",
        items: [
          { productId: "prod_a", quantity: 2 },
          { productId: "prod_b", quantity: 1 },
        ],
        notes: "Less spicy",
      });
      expect(hashA).toBe(hashB);
    });

    it("produces a different hash if quantity or fulfillment/delivery details change", () => {
      const hashA = computePayloadHash({
        storefrontId: "store_1",
        orderType: "STANDARD",
        fulfillmentType: "PICKUP",
        items: [{ productId: "prod_a", quantity: 2 }],
        notes: "",
      });
      const hashB = computePayloadHash({
        storefrontId: "store_1",
        orderType: "STANDARD",
        fulfillmentType: "PICKUP",
        items: [{ productId: "prod_a", quantity: 3 }],
        notes: "",
      });
      const hashC = computePayloadHash({
        storefrontId: "store_1",
        orderType: "BULK",
        fulfillmentType: "DELIVERY",
        deliveryAddress: "42 MG Road",
        bulkDetails: "25 kg pickle",
        items: [{ productId: "prod_a", quantity: 2 }],
        notes: "",
      });
      expect(hashA).not.toBe(hashB);
      expect(hashA).not.toBe(hashC);
    });
  });

  describe("HMAC & constant-time comparison", () => {
    it("binds 6-digit code hash to storefrontId and verifies in constant time", () => {
      const hash1 = hashSixDigitCode("123456", "store_1", "super-secret");
      const hash2 = hashSixDigitCode("123456", "store_2", "super-secret");
      expect(hash1).not.toBe(hash2);
      expect(verifyConstantTimeSecret(hash1, hash1)).toBe(true);
      expect(verifyConstantTimeSecret(hash1, hash2)).toBe(false);
      expect(verifyConstantTimeSecret("short", hash1)).toBe(false);
    });
  });
});
