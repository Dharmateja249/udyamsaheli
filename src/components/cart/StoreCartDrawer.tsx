"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { safeParseJson } from "@/lib/client-fetch";
import {
  calculateOrderSplit,
  formatPaiseToUpiRupees,
  normalizePickupPhone,
  ORDER_CAPS,
} from "@/lib/shared-domain";
import { useCart } from "@/components/cart/CartProvider";

interface CheckoutOrderResponse {
  order?: { id: string };
  error?: string;
  code?: string;
}

interface CheckoutSession {
  isLoaded: boolean;
  account: string | null;
}

export function StoreCartDrawer({ isLoaded, account }: CheckoutSession) {
  const router = useRouter();
  const {
    store,
    cart,
    hydrated,
    isDrawerOpen,
    openDrawer,
    closeDrawer,
    pendingSwitch,
    confirmStoreSwitch,
    cancelStoreSwitch,
    syncNotice,
    clearSyncNotice,
    updateQuantity,
    removeItem,
    clearCart,
  } = useCart();

  const [preferredPickupTime, setPreferredPickupTime] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [pickupPhone, setPickupPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const phoneInput = useRef<HTMLInputElement>(null);

  const idempotencyRef = useRef<{ signature: string; key: string } | null>(null);

  const canCheckout = isLoaded && !!account && !needsSignIn;
  const activeCart =
    hydrated && cart && cart.storefrontId === store.id && cart.items.length > 0
      ? cart
      : null;

  const otherStoreCart =
    hydrated && cart && cart.storefrontId !== store.id && cart.items.length > 0
      ? cart
      : null;

  const totalQuantity = useMemo(
    () =>
      activeCart
        ? activeCart.items.reduce((sum, item) => sum + item.quantity, 0)
        : 0,
    [activeCart]
  );

  const [wantsDelivery, setWantsDelivery] = useState(false);
  const [pincode, setPincode] = useState("");
  const [address, setAddress] = useState("");
  const rates = store.deliveryFees ?? [];
  const delivery = store.pickupEnabled === false || (wantsDelivery && rates.length > 0);
  const fee = delivery ? rates.find(row => row.pincode === pincode)?.feePaise : 0;
  const subtotal = useMemo(
    () =>
      activeCart
        ? activeCart.items.reduce(
            (sum, item) => sum + item.pricePaise * item.quantity,
            0
          )
        : 0,
    [activeCart]
  );

  const totalPaise = subtotal + (fee ?? 0);
  const split = useMemo(() => {
    if (!activeCart) return null;
    try {
      return calculateOrderSplit(
        totalPaise,
        activeCart.paymentPolicy,
        activeCart.advancePercent
      );
    } catch {
      return null;
    }
  }, [activeCart, totalPaise]);

  const signInHref = `/sign-in?redirect_url=${encodeURIComponent(`/store/${store.slug}#checkout`)}`;

  useEffect(() => {
    if (hydrated && activeCart && window.location.hash === "#checkout") {
      openDrawer();
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
  }, [hydrated, activeCart, openDrawer]);

  async function handleCheckout(e: React.FormEvent) {
    e.preventDefault();
    if (!canCheckout || !activeCart || submitting) return;

    setError(null);

    setPhoneError(null);
    let customerPhone: string;
    const contactError = "Enter a 10-digit mobile number starting with 6, 7, 8 or 9.";
    try {
      customerPhone = normalizePickupPhone(pickupPhone);
    } catch {
      setPhoneError(contactError);
      phoneInput.current?.focus();
      return;
    }

    if (delivery && (fee === undefined || address.trim().length < 5)) {
      setError("Enter a supported PIN code and full delivery address.");
      return;
    }
    const trimmedPickup = preferredPickupTime.trim();
    const trimmedNotes = notes.trim();
    const payload = {
      storefrontId: store.id,
      customerPhone,
      fulfillmentType: delivery ? "DELIVERY" : "PICKUP",
      ...(delivery ? {
        deliveryPincode: pincode,
        deliveryAddress: address.trim(),
        expectedDeliveryFeePaise: fee,
      } : {}),
      items: activeCart.items.map(({ productId, quantity }) => ({ productId, quantity })),
      preferredPickupTime: trimmedPickup,
      notes: trimmedNotes,
      expectedTotalPaise: totalPaise,
      expectedPaymentPolicy: activeCart.paymentPolicy,
      expectedAdvancePercent: activeCart.advancePercent,
    };
    setSubmitting(true);
    const attemptSlot = "checkout:" + store.id;
    try {
      // Bind retries to the entire order without writing pickup details to browser storage.
      const raw = JSON.stringify(payload);
      const digest = globalThis.crypto?.subtle
        ? await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))
        : null;
      const signature = digest ? btoa(String.fromCharCode(...new Uint8Array(digest))) : raw;
      if (!idempotencyRef.current || idempotencyRef.current.signature !== signature) {
        const key = crypto.randomUUID?.() ??
          Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
        idempotencyRef.current = { signature, key };
        if (digest) {
          try {
            const saved = JSON.parse(sessionStorage.getItem(attemptSlot) ?? "null");
            if (saved?.signature === signature && typeof saved.key === "string") {
              idempotencyRef.current.key = saved.key;
            }
            sessionStorage.setItem(attemptSlot, JSON.stringify(idempotencyRef.current));
          } catch {
            // Retry with the in-memory key when storage is unavailable.
          }
        }
      }
      const res = await fetch("/api/v1/orders", {
        redirect: "manual",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, idempotencyKey: idempotencyRef.current.key }),
      });

      if (res.status === 401 || res.type === "opaqueredirect") {
        setNeedsSignIn(true);
        setError(
          "Please sign in to continue. Your cart has been saved."
        );
        router.push(signInHref);
        return;
      }

      const data = await safeParseJson<CheckoutOrderResponse>(res);

      if (res.status === 409 && data?.code === "CART_DRIFT") {
        idempotencyRef.current = null;
        try {
          sessionStorage.removeItem(attemptSlot);
        } catch {
          // An invalidated cart will generate a new signature after refresh.
        }
        setError(
          data.error ||
            "Store prices or payment policy changed. Please review your cart."
        );
        router.refresh();
        return;
      }

      if (data?.code === "INVALID_PICKUP_PHONE") {
        setPhoneError(data.error || contactError);
        phoneInput.current?.focus();
        return;
      }

      if (!res.ok || !data?.order?.id) {
        setError(
          data?.error || "Unable to place your order right now. Please try again."
        );
        return;
      }

      idempotencyRef.current = null;
      try {
        sessionStorage.removeItem(attemptSlot);
      } catch {
        // Storage is optional.
      }
      setAddress("");
      setPincode("");
      setPickupPhone("");
      clearCart();
      router.push(`/orders/${data.order.id}`);
    } catch {
      setError("Network error while placing your order. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {otherStoreCart && !pendingSwitch && (
        <div className="fixed inset-x-0 bottom-3 z-30 mx-auto max-w-3xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 shadow-md">
            <span>
              You have {otherStoreCart.items.length} item(s) saved in your cart
              from <strong>{otherStoreCart.storefrontName}</strong>.
            </span>
            <Link
              href={`/store/${otherStoreCart.storefrontSlug}`}
              className="rounded-lg bg-amber-800 px-3 py-1.5 font-semibold text-white hover:bg-amber-900"
            >
              Return to {otherStoreCart.storefrontName}
            </Link>
          </div>
        </div>
      )}

      {activeCart && (
        <div className="fixed inset-x-0 bottom-3 z-30 mx-auto max-w-3xl px-4 sm:px-6">
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-orange-200 bg-orange-700 px-4 py-3 text-white shadow-lg">
            <div>
              <p className="text-xs font-medium text-orange-100">
                {totalQuantity} item{totalQuantity === 1 ? "" : "s"} in cart
              </p>
              <p className="text-base font-bold">
                ₹{formatPaiseToUpiRupees(totalPaise)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setError(null);
                openDrawer();
              }}
              className="rounded-xl bg-white px-4 py-2 text-xs font-bold text-orange-800 hover:bg-orange-50"
            >
              View Cart &amp; Checkout
            </button>
          </div>
        </div>
      )}

      {pendingSwitch && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="switch-store-heading"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <h2
              id="switch-store-heading"
              className="text-lg font-bold text-stone-900"
            >
              Start a new cart?
            </h2>
            <p className="text-sm text-stone-600">
              Your cart currently contains items from{" "}
              <strong>{cart?.storefrontName}</strong>. Adding{" "}
              <strong>{pendingSwitch.product.title}</strong> from{" "}
              <strong>{store.name}</strong> will replace your existing cart.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={cancelStoreSwitch}
                className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Keep Existing Cart
              </button>
              <button
                type="button"
                onClick={confirmStoreSwitch}
                className="rounded-xl bg-orange-700 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-800"
              >
                Clear &amp; Add Item
              </button>
            </div>
          </div>
        </div>
      )}

      {isDrawerOpen && activeCart && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="store-cart-drawer-title"
          className="fixed inset-0 z-40 flex justify-end bg-black/50"
        >
          <div className="flex h-full w-full max-w-md flex-col bg-[#FFFBF7] shadow-2xl">
            <div className="flex items-center justify-between border-b border-stone-200 bg-white px-5 py-4">
              <div>
                <h2
                  id="store-cart-drawer-title"
                  className="text-lg font-bold text-stone-900"
                >
                  {delivery ? "Your Delivery Cart" : "Your Pickup Cart"}
                </h2>
                <p className="text-xs text-stone-500">{store.name}</p>
              </div>
              <button
                type="button"
                aria-label="Close cart"
                onClick={closeDrawer}
                className="rounded-lg border border-stone-300 px-3 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Close
              </button>
            </div>

            <form
              onSubmit={handleCheckout}
              noValidate
              className="flex flex-1 flex-col justify-between overflow-y-auto p-5"
            >
              <div className="space-y-4">
                {syncNotice && (
                  <div
                    role="status"
                    className="flex items-start justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
                  >
                    <span>{syncNotice}</span>
                    <button
                      type="button"
                      onClick={clearSyncNotice}
                      className="font-semibold underline"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
                  >
                    <p>{error}</p>
                  </div>
                )}

                <div className="space-y-2.5">
                  {activeCart.items.map((item) => (
                    <div
                      key={item.productId}
                      className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white p-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-stone-900">
                          {item.title}
                        </p>
                        <p className="text-xs text-stone-500">
                          ₹{formatPaiseToUpiRupees(item.pricePaise)} / {item.unit}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="inline-flex items-center rounded-lg border border-stone-300 bg-stone-50">
                          <button
                            type="button"
                            aria-label={`Decrease ${item.title}`}
                            onClick={() =>
                              updateQuantity(item.productId, item.quantity - 1)
                            }
                            className="px-2 py-1 text-xs font-bold text-stone-700 hover:bg-stone-100"
                          >
                            −
                          </button>
                          <span className="min-w-6 text-center text-xs font-semibold text-stone-900">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            aria-label={`Increase ${item.title}`}
                            disabled={item.quantity >= ORDER_CAPS.MAX_ITEM_QUANTITY}
                            onClick={() =>
                              updateQuantity(item.productId, item.quantity + 1)
                            }
                            className="px-2 py-1 text-xs font-bold text-stone-700 hover:bg-stone-100 disabled:opacity-40"
                          >
                            +
                          </button>
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove ${item.title}`}
                          onClick={() => removeItem(item.productId)}
                          className="text-xs font-medium text-red-700 hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {canCheckout && rates.length > 0 && (
                  <fieldset className="space-y-3 rounded-xl border border-teal-200 p-4 text-sm">
                    <legend className="px-1 font-bold">How would you like to receive this order?</legend>
                    {store.pickupEnabled !== false && (
                      <label className="flex items-center gap-2">
                        <input type="radio" name="fulfillment" checked={!delivery}
                          onChange={() => { setWantsDelivery(false); setError(null); }} />
                        Pickup from the shop
                      </label>
                    )}
                    <label className="flex items-center gap-2">
                      <input type="radio" name="fulfillment" checked={delivery}
                        onChange={() => { setWantsDelivery(true); setError(null); }} />
                      Delivery arranged by the seller
                    </label>
                    {delivery && (
                      <>
                        <label className="block">Delivery PIN code
                          <input inputMode="numeric" autoComplete="postal-code" maxLength={6} value={pincode}
                            onChange={e => { setPincode(e.target.value.replace(/\D/g, "")); setError(null); }}
                            className="mt-1 block w-full rounded-lg border p-2" placeholder="6-digit PIN code" />
                        </label>
                        <p role="status" className="text-sm font-semibold">
                          {fee !== undefined ? (fee === 0 ? "Free delivery" : "Delivery fee: ₹" + formatPaiseToUpiRupees(fee))
                            : pincode.length === 6 ? "This seller does not deliver to this PIN code." : "Enter your PIN code to check the fee."}
                        </p>
                        {fee !== undefined && (
                          <label className="block">Full delivery address
                            <textarea value={address} autoComplete="street-address" maxLength={300}
                              onChange={e => setAddress(e.target.value)} placeholder="House, street, locality and city"
                              className="mt-1 block w-full rounded-lg border p-2" />
                          </label>
                        )}
                      </>
                    )}
                  </fieldset>
                )}
                {split && fee !== undefined && (
                  <div className="space-y-1.5 rounded-xl border border-stone-200 bg-white p-4 text-xs">
                    <div className="flex justify-between text-stone-600">
                      <span>Items</span><span>₹{formatPaiseToUpiRupees(subtotal)}</span>
                    </div>
                    {delivery && <div className="flex justify-between">
                      <span>Delivery</span><span>₹{formatPaiseToUpiRupees(fee)}</span>
                    </div>}
                    <div className="flex justify-between text-stone-600">
                      <span>Payment Policy</span>
                      <span className="font-medium text-stone-900">
                        {activeCart.paymentPolicy === "FULL_ON_PICKUP"
                          ? (delivery ? "Pay on delivery" : "Pay Full on Pickup")
                          : activeCart.paymentPolicy === "FULL_UPFRONT"
                            ? "100% Upfront (UPI)"
                            : `${activeCart.advancePercent}% Advance Upfront`}
                      </span>
                    </div>
                    <div className="flex justify-between text-stone-600">
                      <span>Due Upfront (after seller accepts)</span>
                      <span className="font-semibold text-stone-900">
                        ₹{formatPaiseToUpiRupees(split.upfrontPaise)}
                      </span>
                    </div>
                    <div className="flex justify-between text-stone-600">
                      <span>{delivery ? "Due on delivery" : "Due on Pickup"}</span>
                      <span className="font-semibold text-stone-900">
                        ₹{formatPaiseToUpiRupees(split.remainingPaise)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-stone-100 pt-2 text-sm font-bold text-stone-900">
                      <span>Order Total</span>
                      <span>₹{formatPaiseToUpiRupees(totalPaise)}</span>
                    </div>
                  </div>
                )}

                {canCheckout && (
                  <>
                    <p className="break-words text-sm text-stone-700">Signed in as {account}</p>
                    <div className="space-y-3 rounded-xl border border-stone-200 bg-white p-4">
                      <div>
                        <label
                          htmlFor="cart-pickup-phone"
                          className="block text-sm font-semibold text-stone-900"
                      >
                          Mobile number for {delivery ? "delivery" : "pickup"}
                        </label>
                        <div className="mt-1 flex items-center overflow-hidden rounded-lg border border-stone-300 focus-within:border-orange-600 focus-within:ring-1 focus-within:ring-orange-600">
                          <span className="border-r border-stone-200 bg-stone-50 px-3 py-2.5 text-sm text-stone-700">+91</span>
                          <input
                            ref={phoneInput}
                            id="cart-pickup-phone"
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel-national"
                            maxLength={32}
                            required
                            disabled={submitting}
                            value={pickupPhone}
                            onChange={(event) => {
                              setPickupPhone(event.target.value.replace(/^\s*\+91[ -]*/, ""));
                              setPhoneError(null);
                          }}
                            placeholder="10-digit mobile number"
                            aria-invalid={Boolean(phoneError)}
                            aria-describedby="pickup-phone-hint pickup-phone-error"
                            className="min-w-0 flex-1 px-3 py-2.5 text-base text-stone-900 outline-none"
                        />
                        </div>
                        <p id="pickup-phone-hint" className="mt-1 text-xs text-stone-600">
                          The seller will use this number to coordinate your order. No OTP is needed.
                        </p>
                        <p id="pickup-phone-error" role="alert" className="text-xs text-red-700">
                          {phoneError}
                        </p>
                      </div>
                      <div>
                        <label
                          htmlFor="cart-pickup-time"
                          className="block text-xs font-medium text-stone-700"
                      >
                          Preferred {delivery ? "Delivery" : "Pickup"} Time (optional)
                        </label>
                        <input
                          id="cart-pickup-time"
                          type="text"
                          maxLength={120}
                          value={preferredPickupTime}
                          onChange={(e) => setPreferredPickupTime(e.target.value)}
                          placeholder="e.g. Tomorrow evening 5–6 PM"
                          className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
                      />
                      </div>
                      <div>
                        <label
                          htmlFor="cart-order-notes"
                          className="block text-xs font-medium text-stone-700"
                      >
                          Notes for Seller (optional)
                        </label>
                        <textarea
                          id="cart-order-notes"
                          rows={2}
                          maxLength={500}
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          placeholder="Spice preference, gift packing, etc."
                          className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
                      />
                      </div>
                    </div>

                    <div className="rounded-xl border border-orange-100 bg-orange-50/70 p-3 text-xs text-stone-700">
                      <p className="font-medium text-stone-900">
                        {delivery ? "The seller receives your delivery address after accepting the order." :
                          "By ordering, you agree to share this pickup number with the seller."}
                      </p>
                      <p className="mt-1 text-stone-600">
                        UdyamSaheli is an intermediary and does not hold or refund
                        payments. Contact and payment details unlock after the seller
                        accepts your order.
                      </p>
                    </div>
                  </>
                )}
              </div>

              <div className="mt-5 space-y-2 border-t border-stone-200 pt-4">
                {canCheckout ? (
                  <button
                    type="submit"
                    disabled={submitting || !store.acceptingOrders || fee === undefined}
                    className="w-full rounded-xl bg-orange-700 px-4 py-3 text-sm font-bold text-white hover:bg-orange-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {submitting
                      ? "Placing Order..."
                      : fee === undefined ? "Check delivery PIN code"
                      : `Place ${delivery ? "Delivery" : "Pickup"} Order • ₹${formatPaiseToUpiRupees(totalPaise)}`}
                  </button>
                ) : !isLoaded ? (
                  <p role="status">Checking sign-in…</p>
                ) : (
                  <Link href={signInHref} className="block rounded-xl bg-orange-700 px-4 py-3 text-center text-sm font-bold text-white">
                    Sign in to continue checkout
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPickupPhone("");
                    setPhoneError(null);
                    clearCart();
                  }}
                  disabled={submitting}
                  className="w-full rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  Clear Cart
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
