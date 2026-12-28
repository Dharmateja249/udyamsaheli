import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { OrderStatus } from "@prisma/client";
import { stripInvisibleUnicode, type OrderActor } from "./shared-domain";

export * from "./shared-domain";

export function sellerVerification(user: { sellerVerifiedAt?: Date | null; sellerWhatsappNumber?: string | null }) {
  if (!user.sellerWhatsappNumber || !user.sellerVerifiedAt ||
      user.sellerVerifiedAt.getTime() <= Date.now() - 30 * 60_000) return null;
  return { whatsappNumber: user.sellerWhatsappNumber, whatsappVerifiedAt: user.sellerVerifiedAt };
}

const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "seller",
  "store",
  "stores",
  "products",
  "orders",
  "sign-in",
  "sign-up",
  "terms",
  "privacy",
  "health",
  "webhooks",
]);

/** Generates a URL-safe slug, trimming trailing hyphens after slicing and falling back for non-ASCII scripts. */
export function generateSlug(name: string, fallbackSuffix?: string): string {
  const cleaned = stripInvisibleUnicode(name)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replace(/^-+|-+$/g, "");

  if (cleaned.length >= 2) {
    return RESERVED_SLUGS.has(cleaned) ? `${cleaned}-shop` : cleaned;
  }
  const suffix = fallbackSuffix ?? randomBytes(3).toString("hex");
  return `shop-${suffix}`;
}

const SELLER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ["ACCEPTED", "CANCELLED"],
  QUOTED: ["ACCEPTED", "CANCELLED"],
  ACCEPTED: ["READY", "CANCELLED"],
  READY: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransitionOrderStatus(
  from: OrderStatus,
  to: OrderStatus,
  actor: OrderActor
): boolean {
  if (from === "COMPLETED" || from === "CANCELLED") {
    return false;
  }
  if (actor === "CUSTOMER" || actor === "SYSTEM") {
    return to === "CANCELLED" && (from === "PENDING" || from === "QUOTED");
  }
  return SELLER_TRANSITIONS[from].includes(to);
}

/**
 * Canonicalizes order items by productId and rejects duplicate productId entries
 * so item-quantity limits cannot be bypassed via duplicate lines.
 */
export function computePayloadHash(payload: {
  customerPhone?: string;
  storefrontId: string;
  orderType?: "STANDARD" | "BULK";
  fulfillmentType?: "PICKUP" | "DELIVERY";
  deliveryAddress?: string | null;
  deliveryPincode?: string;
  deliveryFeePaise?: number;
  bulkDetails?: string | null;
  items: Array<{ productId: string; quantity: number }>;
  notes?: string;
  preferredPickupTime?: string | null;
}): string {
  const seenIds = new Set<string>();
  for (const item of payload.items) {
    if (seenIds.has(item.productId)) {
      throw new Error("Duplicate productId entries are not allowed in an order");
    }
    seenIds.add(item.productId);
  }

  const canonical = {
    // Retain hashes for pre-existing orders created without a supplied pickup number.
    ...(payload.customerPhone !== undefined ? { customerPhone: payload.customerPhone } : {}),
    storefrontId: payload.storefrontId,
    orderType: payload.orderType ?? "STANDARD",
    fulfillmentType: payload.fulfillmentType ?? "PICKUP",
    deliveryAddress: payload.deliveryAddress ?? null,
    ...(payload.fulfillmentType === "DELIVERY" && payload.deliveryPincode ? {
      deliveryPincode: payload.deliveryPincode, deliveryFeePaise: payload.deliveryFeePaise,
    } : {}),
    bulkDetails: payload.bulkDetails ?? null,
    items: [...payload.items]
      .map((item) => ({ productId: item.productId, quantity: item.quantity }))
      .sort((a, b) => a.productId.localeCompare(b.productId)),
    notes: payload.notes ?? "",
    preferredPickupTime: payload.preferredPickupTime ?? null,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** Binds a 6-digit verification code to storefrontId using HMAC-SHA256 to prevent offline brute force. */
export function hashSixDigitCode(
  code: string,
  storefrontId: string,
  secret: string
): string {
  return createHmac("sha256", secret)
    .update(`${storefrontId}:${code}`)
    .digest("hex");
}

/** Constant-time equality over SHA-256 digests; rejects empty strings cleanly. */
export function verifyConstantTimeSecret(a: string, b: string): boolean {
  if (!a || !b) {
    return false;
  }
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB);
}
