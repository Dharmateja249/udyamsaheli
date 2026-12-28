"use client";

import { fulfillmentLabel } from "@/lib/fulfillment";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { PublicProductDto } from "@/lib/public-storefront";
import {
  addCartProduct, CART_STORAGE_KEY, parseStoredCart, writeStoredCart,
  type CartShop, type StoredCart,
} from "./CartProvider";

type Listing = Omit<PublicProductDto, "description"> & {
  imageUrl: string | null;
  storefront: CartShop & { locality: string; pincode: string };
};

export function MarketplaceProducts({ products }: { products: Listing[] }) {
  const [cart, setCart] = useState<StoredCart | null>(null);
  const [pending, setPending] = useState<Listing | null>(null);
  const [message, setMessage] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    function refresh() {
      setCart(parseStoredCart(localStorage.getItem(CART_STORAGE_KEY)));
    }
    refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, []);

  function add(item: Listing, replace = false) {
    const current = parseStoredCart(localStorage.getItem(CART_STORAGE_KEY));
    const result = addCartProduct(replace ? null : current, item.storefront, item);
    if (result.kind === "switch") {
      setCart(current);
      setPending(item);
      dialog.current?.showModal();
      return;
    }
    if (result.kind === "notice") return setMessage(result.message);
    writeStoredCart(result.cart);
    setCart(result.cart);
    setMessage(item.title + " added to cart");
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {products.map(item => {
          const shop = item.storefront;
          const available = item.inStock || item.isMadeToOrder;
          return (
            <article key={item.id} className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white">
              <Link href={"/store/" + shop.slug + "#product-" + item.id} className="flex-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={item.imageUrl || "/shop-cover.svg"} alt="" loading="lazy" className="aspect-square w-full object-cover" />
                <div className="space-y-1 p-3">
                  <h3 className="break-words font-semibold">{item.title}</h3>
                  <p className="text-lg font-bold text-teal-950">₹{item.pricePaise / 100} <span className="text-xs font-normal text-stone-600">/ {item.unit}</span></p>
                  <p className="text-sm text-orange-800">{shop.name}</p>
                  <p className="text-xs capitalize text-stone-600">{shop.locality} · {shop.pincode}</p>
                  <p className="text-xs font-semibold text-teal-800">{fulfillmentLabel(shop)}</p>
                  {!item.inStock && item.isMadeToOrder && <p className="text-xs">Made to order</p>}
                </div>
              </Link>
              <button type="button" onClick={() => add(item)} disabled={!available || !shop.acceptingOrders}
                className="m-3 mt-0 rounded-xl bg-orange-700 px-2 py-2.5 text-sm font-semibold text-white hover:bg-orange-800 disabled:bg-stone-500">
                {!shop.acceptingOrders ? "Orders paused" : available ? "Add to Cart" : "Sold out"}
              </button>
            </article>
          );
        })}
      </div>
      <div role="status" className="sr-only">{message}</div>
      {cart && (
        <div className="sticky bottom-3 z-10 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-teal-950 p-4 text-sm text-white shadow-lg">
          <span>{cart.storefrontName} · {cart.items.reduce((n, item) => n + item.quantity, 0)} in cart</span>
          <Link href={"/store/" + cart.storefrontSlug + "#checkout"} className="rounded-xl bg-white px-4 py-2 font-bold text-teal-950">View cart</Link>
        </div>
      )}
      <dialog ref={dialog} onClose={() => setPending(null)} aria-labelledby="switch-shop"
        className="m-auto max-w-sm rounded-2xl p-6 backdrop:bg-black/50">
        <h3 id="switch-shop" className="text-lg font-bold">Start a new cart?</h3>
        <p className="my-4">You can order from one shop at a time. Replace your items from {cart?.storefrontName} with {pending?.title} from {pending?.storefront.name}?</p>
        <form method="dialog" className="flex flex-wrap gap-3">
          <button className="rounded-xl border p-3">Keep my cart</button>
          <button onClick={() => pending && add(pending, true)} className="rounded-xl bg-orange-700 p-3 text-white">Replace cart</button>
        </form>
      </dialog>
    </>
  );
}
