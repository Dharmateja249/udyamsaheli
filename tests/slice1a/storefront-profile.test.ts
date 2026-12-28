import { describe, expect, it, vi } from "vitest";
import { createMeHandler } from "@/app/api/v1/me/handler";
import { createStorefrontMeHandler } from "@/app/api/v1/storefronts/me/handler";

describe("Auth & Storefront Setup (/api/v1/me & /api/v1/storefronts/me)", () => {
  it("GET /api/v1/me returns 401 for unauthenticated visitors", async () => {
    const handler = createMeHandler({
      getAuthUser: async () => null,
      upsertUserAndLoadStorefront: vi.fn(),
    });
    const res = await handler();
    expect(res.status).toBe(401);
  });

  it("PUT /api/v1/storefronts/me rejects ADVANCE_PERCENT or FULL_UPFRONT when upiId is missing", async () => {
    const handler = createStorefrontMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: vi.fn().mockResolvedValue({ id: "u_1" }),
      getStorefrontByUserId: vi.fn().mockResolvedValue(null),
      saveStorefront: vi.fn(),
      revalidateStore: vi.fn(),
    });

    const req = new Request("http://localhost/api/v1/storefronts/me", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Meera Rasoi",
        category: "FOOD_SPICES",
        locationVisibility: "HOME_BASED",
        locality: "Malviya Nagar",
        landmark: "Near Central Park",
        pincode: "302017",
        fullAddress: "House 12, Sector 4",
        paymentPolicy: "ADVANCE_PERCENT",
        advancePercent: 30,
        upiId: "",
      }),
    });

    const res = await handler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/upi/i);
  });

  it("blocks a new shop even when the caller supplies a verified flag and accepts no orders", async () => {
    const handler = createStorefrontMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: vi.fn().mockResolvedValue({ id: "u_1" }),
      getStorefrontByUserId: vi.fn().mockResolvedValue(null),
      saveStorefront: vi.fn(),
      revalidateStore: vi.fn(),
    });

    const req = new Request("http://localhost/api/v1/storefronts/me", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Meera Rasoi",
        category: "FOOD_SPICES",
        locationVisibility: "HOME_BASED",
        locality: "Malviya Nagar",
        landmark: "Near Central Park",
        pincode: "302017",
        fullAddress: "House 12, Sector 4",
        paymentPolicy: "FULL_ON_PICKUP",
        acceptingOrders: false,
        whatsappVerifiedAt: new Date().toISOString(),
      }),
    });

    const res = await handler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/whatsapp/i);
  });

  it("PUT /api/v1/storefronts/me blocks enabling acceptingOrders before whatsappVerifiedAt is set", async () => {
    const handler = createStorefrontMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: vi.fn().mockResolvedValue({ id: "u_1" }),
      getStorefrontByUserId: vi.fn().mockResolvedValue({
        id: "sf_1",
        slug: "meera-rasoi",
        whatsappVerifiedAt: null,
      }),
      saveStorefront: vi.fn(),
      revalidateStore: vi.fn(),
    });

    const req = new Request("http://localhost/api/v1/storefronts/me", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Meera Rasoi",
        category: "FOOD_SPICES",
        locationVisibility: "HOME_BASED",
        locality: "Malviya Nagar",
        landmark: "Near Central Park",
        pincode: "302017",
        fullAddress: "House 12, Sector 4",
        paymentPolicy: "FULL_ON_PICKUP",
        acceptingOrders: true,
      }),
    });

    const res = await handler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/whatsapp/i);
  });

  it("keeps slug immutable on updates and calls revalidateStore", async () => {
    const saveStorefront = vi.fn().mockResolvedValue({
      id: "sf_1",
      slug: "meera-rasoi",
      name: "Meera's Kitchen",
    });
    const revalidateStore = vi.fn();

    const handler = createStorefrontMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: vi.fn().mockResolvedValue({ id: "u_1" }),
      getStorefrontByUserId: vi.fn().mockResolvedValue({
        id: "sf_1",
        slug: "meera-rasoi",
        whatsappVerifiedAt: new Date(),
      }),
      saveStorefront,
      revalidateStore,
    });

    const req = new Request("http://localhost/api/v1/storefronts/me", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "hacked-new-slug",
        name: "Meera's Kitchen",
        category: "FOOD_SPICES",
        locationVisibility: "HOME_BASED",
        locality: "Malviya Nagar",
        landmark: "Near Central Park",
        pincode: "302017",
        fullAddress: "House 12, Sector 4",
        paymentPolicy: "FULL_ON_PICKUP",
        acceptingOrders: true,
      }),
    });

    const res = await handler(req);
    expect(res.status).toBe(200);
    expect(saveStorefront).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "meera-rasoi",
        name: "Meera's Kitchen",
      })
    );
    expect(revalidateStore).toHaveBeenCalledWith("meera-rasoi");
  });
});
