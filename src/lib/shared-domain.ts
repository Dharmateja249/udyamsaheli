import { parsePhoneNumberFromString } from "libphonenumber-js";
import type { PaymentPolicy } from "@prisma/client";

export const ORDER_CAPS = {
  MAX_ORDERS_PER_USER_PER_HOUR: 10,
  MAX_ORDERS_PER_STORE_PER_HOUR: 60,
  MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE: 3,
  MAX_LINE_ITEMS_PER_ORDER: 25,
  MAX_ITEM_QUANTITY: 50,
  MAX_ORDER_TOTAL_PAISE: 2_000_000_000,
  MAX_UPLOAD_PER_USER_PER_HOUR: 30,
  PENDING_ORDER_TTL_HOURS: 24,
} as const;

export const WHATSAPP_VERIFICATION_CONFIG = {
  DAILY_SEND_LIMIT: 5,
  MAX_ATTEMPTS: 5,
  CODE_TTL_MS: 10 * 60 * 1000,
} as const;

export const NOTIFICATION_CONFIG = {
  MAX_ATTEMPTS: 5,
} as const;

export type OrderActor = "CUSTOMER" | "SELLER" | "SYSTEM";

/** Strips invisible zero-width and Bidi override characters before validation. */
export function stripInvisibleUnicode(value: string): string {
  return value.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");
}

/**
 * Splits total integer paise into upfront and remaining balances using integer floor
 * so that `upfrontPaise + remainingPaise === totalPaise` always holds.
 */
export function calculateOrderSplit(
  totalPaise: number,
  paymentPolicy: PaymentPolicy,
  advancePercent: number | null
): { upfrontPaise: number; remainingPaise: number } {
  if (!Number.isInteger(totalPaise) || totalPaise < 0) {
    throw new Error("totalPaise must be a non-negative integer");
  }
  if (totalPaise > ORDER_CAPS.MAX_ORDER_TOTAL_PAISE) {
    throw new Error("Order total exceeds maximum allowed limit");
  }

  if (paymentPolicy === "FULL_ON_PICKUP") {
    if (advancePercent !== null) {
      throw new Error("advancePercent must be null for FULL_ON_PICKUP");
    }
    return { upfrontPaise: 0, remainingPaise: totalPaise };
  }

  if (paymentPolicy === "FULL_UPFRONT") {
    if (advancePercent !== null) {
      throw new Error("advancePercent must be null for FULL_UPFRONT");
    }
    return { upfrontPaise: totalPaise, remainingPaise: 0 };
  }

  if (
    advancePercent === null ||
    !Number.isInteger(advancePercent) ||
    advancePercent < 1 ||
    advancePercent > 99
  ) {
    throw new Error("advancePercent must be an integer between 1 and 99 for ADVANCE_PERCENT");
  }

  const upfrontPaise = Math.floor((totalPaise * advancePercent) / 100);
  return {
    upfrontPaise,
    remainingPaise: totalPaise - upfrontPaise,
  };
}

/** Formats integer paise to a 2-decimal rupee string required by UPI links. */
export function formatPaiseToUpiRupees(paise: number): string {
  if (!Number.isInteger(paise) || paise < 0) {
    throw new Error("paise must be a non-negative integer");
  }
  const rupees = Math.floor(paise / 100);
  const remPaise = String(paise % 100).padStart(2, "0");
  return `${rupees}.${remPaise}`;
}

export function formatOrderNumber(orderNumber: number): string {
  return `#${String(orderNumber).padStart(4, "0")}`;
}

export function buildUpiUri(params: {
  upiId: string;
  payeeName: string;
  amountPaise: number;
  orderNumber: number;
}): string {
  if (!Number.isInteger(params.amountPaise) || params.amountPaise < 100) {
    throw new Error("UPI payment amount must be at least ₹1.00 (100 paise)");
  }
  const pairs: Array<[string, string]> = [
    ["pa", params.upiId.trim()],
    ["pn", params.payeeName.trim()],
    ["am", formatPaiseToUpiRupees(params.amountPaise)],
    ["cu", "INR"],
    ["tn", `Order ${formatOrderNumber(params.orderNumber)}`],
  ];
  const query = pairs
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return `upi://pay?${query}`;
}

/** Accept local digits or a pasted +91 number without treating the contact as proof of identity. */
export function normalizePickupPhone(value: string): string {
  const digits = value.trim().replace(/[ ()-]/g, "");
  if (!/^(?:\+?91)?[6-9]\d{9}$/.test(digits)) {
    throw new Error("Enter a 10-digit Indian mobile number starting with 6, 7, 8 or 9.");
  }
  return normalizeIndianPhone(digits.slice(-10));
}

/** Normalizes valid Indian mobile numbers (`+91[6-9]XXXXXXXXX`) to E.164 and rejects landlines/toll-free/non-IN. */
export function normalizeIndianPhone(input: string): string {
  const trimmed = input.trim();
  if (!/^[+\d\s\-()]+$/.test(trimmed)) {
    throw new Error("Please enter a valid 10-digit Indian mobile number");
  }
  const parsed = parsePhoneNumberFromString(trimmed, "IN");
  if (
    !parsed ||
    !parsed.isValid() ||
    parsed.country !== "IN" ||
    !/^\+91[6-9]\d{9}$/.test(parsed.number)
  ) {
    throw new Error("Please enter a valid 10-digit Indian mobile number");
  }
  return parsed.number;
}

export function buildWhatsAppUrl(params: {
  phoneE164: string;
  text: string;
}): string {
  const normalized = normalizeIndianPhone(params.phoneE164);
  const digits = normalized.replace(/^\+/, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(params.text)}`;
}

