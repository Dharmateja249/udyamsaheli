import { describe, expect, it } from "vitest";
import { addCartProduct, type CartShop } from "@/components/cart/CartProvider";
import { deliveryRates } from "@/lib/fulfillment";

const shop: CartShop = {
  id: "a", name: "A", slug: "a", acceptingOrders: true,
  paymentPolicy: "FULL_ON_PICKUP", advancePercent: null,
};
const item = {
  id: "p", title: "Laddu", unit: "pack", pricePaise: 10000,
  imageKey: null, inStock: true, isMadeToOrder: false,
};

describe("marketplace cart", () => {
  it("merges quantities from one seller and asks before starting another cart", () => {
    const first = addCartProduct(null, shop, item);
    if (first.kind !== "added") throw Error("Expected first product");
    const second = addCartProduct(first.cart, shop, item);
    if (second.kind !== "added") throw Error("Expected second product");
    expect(second.cart.items).toHaveLength(1);
    expect(second.cart.items[0].quantity).toBe(2);
    const other = { ...shop, id: "b", slug: "b", name: "B" };
    expect(addCartProduct(second.cart, other, { ...item, id: "other" }).kind).toBe("switch");
    expect(second.cart.storefrontId).toBe("a");
    expect(second.cart.items).toHaveLength(1);
  });

  it("rejects invalid PIN codes, duplicate areas and non-integer or negative paise", () => {
    const row = { pincode: "500001", feePaise: 0 };
    expect(deliveryRates.safeParse([row]).success).toBe(true);
    for (const invalid of [[row, row], [{ ...row, pincode: "000000" }],
      [{ ...row, feePaise: -1 }], [{ ...row, feePaise: 1.25 }]]) {
      expect(deliveryRates.safeParse(invalid).success).toBe(false);
    }
  });
});
