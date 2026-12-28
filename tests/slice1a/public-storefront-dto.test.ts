import { describe, expect, it } from "vitest";
import { toPublicStorefrontDto } from "@/lib/public-storefront";

function collectAllKeys(obj: unknown, prefix = ""): string[] {
  if (obj === null || typeof obj !== "object") return [];
  if (Array.isArray(obj)) {
    return obj.flatMap((item, idx) => collectAllKeys(item, `${prefix}[${idx}]`));
  }
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    keys.push(k);
    keys.push(...collectAllKeys(v, `${prefix}.${k}`));
  }
  return keys;
}

const baseStoreRecord = {
  id: "sf_1",
  userId: "user_1",
  slug: "meera-rasoi",
  name: "Meera's Rasoi",
  category: "FOOD_SPICES" as const,
  locationVisibility: "HOME_BASED" as const,
  locality: "Malviya Nagar, Jaipur",
  landmark: "Behind Central Park Gate 2",
  pincode: "302017",
  fullAddress: "Flat 402, Shanti Residency",
  whatsappNumber: "+919876543210",
  pendingWhatsappNumber: "+919999999999",
  whatsappCodeHash: "secret-hash",
  whatsappVerifiedAt: new Date(),
  acceptingOrders: true,
  acceptsBulkOrders: false,
  bulkOrderNote: null,
  paymentPolicy: "ADVANCE_PERCENT" as const,
  advancePercent: 30,
  upiId: "meera@okaxis",
  fssaiNumber: "12345678901234",
  coverImageKey: "sellers/user_1/cover.jpg",
  description: "Homemade pickles",
  isActive: true,
  user: { loginPhone: "+919876543210" },
  products: [
    {
      id: "p_1",
      title: "Mango Pickle",
      description: "Sun-cured",
      pricePaise: 28000,
      unit: "500g",
      imageKey: "sellers/user_1/p1.webp",
      inStock: true,
      isMadeToOrder: false,
      deletedAt: null,
    },
  ],
};

describe("Public Storefront DTO & Forbidden-Keys Deep Scan", () => {
  it("strips whatsappNumber, upiId, loginPhone, fullAddress, and landmark for HOME_BASED stores", () => {
    const dto = toPublicStorefrontDto(baseStoreRecord, 0);
    expect(dto).not.toBeNull();
    expect(dto!.acceptsUpi).toBe(true);
    expect(dto!.ordersCompleted).toBeNull();

    const keys = collectAllKeys(dto);
    for (const forbidden of [
      "whatsappNumber",
      "pendingWhatsappNumber",
      "whatsappCodeHash",
      "upiId",
      "loginPhone",
      "fullAddress",
      "landmark",
      "userId",
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it("reveals fullAddress and landmark for PUBLIC_SHOP while still hiding whatsappNumber, upiId, loginPhone", () => {
    const dto = toPublicStorefrontDto(
      { ...baseStoreRecord, locationVisibility: "PUBLIC_SHOP" },
      4
    );
    expect(dto).not.toBeNull();
    expect(dto!.fullAddress).toBe("Flat 402, Shanti Residency");
    expect(dto!.landmark).toBe("Behind Central Park Gate 2");
    expect(dto!.ordersCompleted).toBe(4);

    const keys = collectAllKeys(dto);
    for (const forbidden of [
      "whatsappNumber",
      "pendingWhatsappNumber",
      "whatsappCodeHash",
      "upiId",
      "loginPhone",
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it("returns null when storefront isActive is false", () => {
    expect(
      toPublicStorefrontDto({ ...baseStoreRecord, isActive: false }, 2)
    ).toBeNull();
  });
});
