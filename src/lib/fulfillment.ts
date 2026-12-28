import { z } from "zod";

export const pinCode = z.string().trim().regex(/^[1-9]\d{5}$/, "Enter a valid six-digit PIN code.");
export const deliveryRates = z.array(z.object({
  pincode: pinCode,
  feePaise: z.number().int().nonnegative().max(2147483647),
})).refine(rows => new Set(rows.map(row => row.pincode)).size === rows.length,
  "Enter each delivery PIN code only once.");

export type DeliveryRate = z.infer<typeof deliveryRates>[number];

export function readRates(value: unknown): DeliveryRate[] {
  const parsed = deliveryRates.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export function fulfillmentLabel(shop: { pickupEnabled?: boolean; deliveryFees?: unknown }) {
  if (!readRates(shop.deliveryFees).length) return "Pickup only";
  return shop.pickupEnabled === false ? "Seller delivery only" : "Pickup or seller delivery";
}
