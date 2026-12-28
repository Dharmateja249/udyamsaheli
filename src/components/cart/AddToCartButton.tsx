"use client";

import { ORDER_CAPS } from "@/lib/shared-domain";
import type { PublicProductDto } from "@/lib/public-storefront";
import { useCart } from "@/components/cart/CartProvider";

export function AddToCartButton({ product }: { product: PublicProductDto }) {
  const { store, addItem, updateQuantity, getItemQuantity, openDrawer } = useCart();

  const isOrderable = product.inStock || product.isMadeToOrder;
  const qtyInCart = getItemQuantity(product.id);

  if (!store.acceptingOrders) {
    return (
      <button
        type="button"
        disabled
        className="cursor-not-allowed rounded-lg border border-stone-200 bg-stone-100 px-3 py-1.5 text-xs font-semibold text-stone-400"
      >
        Shop Paused
      </button>
    );
  }

  if (!isOrderable) {
    return (
      <button
        type="button"
        disabled
        className="cursor-not-allowed rounded-lg border border-stone-200 bg-stone-100 px-3 py-1.5 text-xs font-semibold text-stone-400"
      >
        Out of Stock
      </button>
    );
  }

  if (qtyInCart > 0) {
    return (
      <div className="flex items-center gap-2">
        <div className="inline-flex items-center rounded-lg border border-orange-300 bg-orange-50">
          <button
            type="button"
            aria-label={`Decrease quantity of ${product.title}`}
            onClick={() => updateQuantity(product.id, qtyInCart - 1)}
            className="px-2.5 py-1 text-xs font-bold text-orange-800 hover:bg-orange-100"
          >
            −
          </button>
          <span
            aria-label={`Quantity of ${product.title}`}
            className="min-w-6 text-center text-xs font-semibold text-stone-900"
          >
            {qtyInCart}
          </span>
          <button
            type="button"
            aria-label={`Increase quantity of ${product.title}`}
            disabled={qtyInCart >= ORDER_CAPS.MAX_ITEM_QUANTITY}
            onClick={() => updateQuantity(product.id, qtyInCart + 1)}
            className="px-2.5 py-1 text-xs font-bold text-orange-800 hover:bg-orange-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            +
          </button>
        </div>
        <button
          type="button"
          onClick={openDrawer}
          className="rounded-lg bg-orange-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-orange-800"
        >
          View Cart
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => addItem(product, 1)}
      className="rounded-lg bg-orange-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-orange-800"
    >
      Add to Cart
    </button>
  );
}
