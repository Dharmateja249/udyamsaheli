"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import type { OrderStatus, PaymentPolicy, PaymentStatus } from "@prisma/client";
import { safeParseJson } from "@/lib/client-fetch";
import {
  buildUpiUri,
  buildWhatsAppUrl,
  formatPaiseToUpiRupees,
} from "@/lib/shared-domain";
import type { OrderDto } from "@/lib/order-dto";

interface OrderDetailResponse {
  order?: OrderDto;
  error?: string;
}

const STATUS_BADGE_STYLES: Record<OrderStatus, string> = {
  PENDING: "bg-amber-100 text-amber-900",
  QUOTED: "bg-sky-100 text-sky-900",
  ACCEPTED: "bg-orange-100 text-orange-900",
  READY: "bg-emerald-100 text-emerald-900",
  COMPLETED: "bg-stone-200 text-stone-800",
  CANCELLED: "bg-red-100 text-red-800",
};

const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  UNPAID: "Unpaid",
  ADVANCE_PAID: "Advance Paid",
  PAID: "Paid",
};

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRemainingWindow(expiresAtIso: string, nowMs: number | null): string | null {
  if (nowMs === null) return null;
  const diffMs = new Date(expiresAtIso).getTime() - nowMs;
  if (Number.isNaN(diffMs)) return null;
  if (diffMs <= 0) return "Expired";
  const totalMins = Math.floor(diffMs / 60_000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0) {
    return `${hours}h ${mins}m remaining`;
  }
  return `${mins}m remaining`;
}

function formatPaymentPolicyLabel(
  policy: PaymentPolicy,
  advancePercent: number | null
): string {
  if (policy === "FULL_ON_PICKUP") return "Pay Full on Pickup";
  if (policy === "FULL_UPFRONT") return "100% Upfront (UPI)";
  return `${advancePercent ?? 0}% Advance Upfront + Rest on Pickup`;
}

export function CustomerOrderClient({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [unauth, setUnauth] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [nowMs, setNowMs] = useState<number | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [upiQrDataUrl, setUpiQrDataUrl] = useState<string | null>(null);
  const [copiedUpi, setCopiedUpi] = useState(false);

  const fetchOrder = useCallback(
    async (options?: { preserveError?: boolean }) => {
      const preserveError = options?.preserveError ?? false;
      if (!preserveError) {
        setError(null);
      }
      try {
        const res = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}`);
        if (res.status === 401 || (res.redirected && res.url.includes("/sign-in"))) {
          setUnauth(true);
          return;
        }
        if (res.status === 404) {
          setNotFound(true);
          return;
        }
        const data = await safeParseJson<OrderDetailResponse>(res);
        if (!res.ok || !data?.order) {
          if (!preserveError) {
            setError(data?.error || "Unable to load order details.");
          }
          return;
        }
        setOrder(data.order);
      } catch {
        if (!preserveError) {
          setError("Unable to load order details. Please try again.");
        }
      } finally {
        setLoading(false);
      }
    },
    [orderId]
  );

  useEffect(() => {
    let active = true;
    fetch(`/api/v1/orders/${encodeURIComponent(orderId)}`)
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401 || (res.redirected && res.url.includes("/sign-in"))) {
          setUnauth(true);
          return;
        }
        if (res.status === 404) {
          setNotFound(true);
          return;
        }
        const data = await safeParseJson<OrderDetailResponse>(res);
        if (!active) return;
        if (!res.ok || !data?.order) {
          setError(data?.error || "Unable to load order details.");
          return;
        }
        setOrder(data.order);
      })
      .catch(() => {
        if (active) {
          setError("Unable to load order details. Please try again.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [orderId]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) setNowMs(Date.now());
    });
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const upiUri = useMemo(() => {
    if (!order || order.viewerRole !== "CUSTOMER") return null;
    if (
      order.paymentStatus !== "UNPAID" ||
      !order.storefront.upiId ||
      order.paymentPolicySnapshot === "FULL_ON_PICKUP" ||
      order.upfrontPaise === null ||
      order.upfrontPaise < 100
    ) {
      return null;
    }
    try {
      return buildUpiUri({
        upiId: order.storefront.upiId,
        payeeName: order.storefront.name,
        amountPaise: order.upfrontPaise,
        orderNumber: order.orderNumber,
      });
    } catch {
      return null;
    }
  }, [order]);

  useEffect(() => {
    if (!upiUri) {
      Promise.resolve().then(() => setUpiQrDataUrl(null));
      return;
    }
    let active = true;
    QRCode.toDataURL(upiUri, { width: 220, margin: 2 })
      .then((url) => {
        if (active) setUpiQrDataUrl(url);
      })
      .catch(() => {
        if (active) setUpiQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [upiUri]);

  async function handleCancelOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!order || cancelling) return;
    setCancelling(true);
    setError(null);
    setNotice(null);

    try {
      const trimmedReason = cancelReason.trim();
      const res = await fetch(
        `/api/v1/orders/${encodeURIComponent(order.id)}/cancel`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            trimmedReason ? { cancelReason: trimmedReason } : {}
          ),
        }
      );

      if (res.status === 401 || (res.redirected && res.url.includes("/sign-in"))) {
        setUnauth(true);
        return;
      }

      const data = await safeParseJson<OrderDetailResponse>(res);
      if (res.status === 410 || res.status === 409) {
        setError(
          data?.error ||
            "This order can no longer be cancelled. Refreshing latest status."
        );
        await fetchOrder({ preserveError: true });
        return;
      }

      if (!res.ok || !data?.order) {
        setError(data?.error || "Unable to cancel this order.");
        return;
      }

      setOrder(data.order);
      setCancelReason("");
      setNotice("Order cancelled.");
    } catch {
      setError("Network error while cancelling order. Please try again.");
    } finally {
      setCancelling(false);
    }
  }

  async function handleCopyUpi(upiId: string) {
    try {
      await navigator.clipboard.writeText(upiId);
      setCopiedUpi(true);
      window.setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  if (loading) {
    return <p className="text-sm text-stone-500">Loading order details...</p>;
  }

  if (unauth) {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center shadow-xs">
        <h1 className="text-lg font-bold text-stone-900">Sign in to view this order</h1>
        <p className="mt-1 text-sm text-stone-600">
          Your order details, seller contact, and pickup address are protected.
        </p>
        <Link
          href={`/sign-in?redirect_url=${encodeURIComponent(`/orders/${orderId}`)}`}
          className="mt-4 inline-block rounded-xl bg-orange-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-800"
        >
          Sign In
        </Link>
      </div>
    );
  }

  if (notFound || !order) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-xs">
        <h1 className="text-lg font-bold text-stone-900">Order not found</h1>
        <p className="mt-1 text-sm text-stone-600">
          {error || "This order does not exist or belongs to another account."}
        </p>
        <Link
          href="/orders"
          className="mt-4 inline-block rounded-xl bg-orange-700 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-800"
        >
          Back to My Orders
        </Link>
      </div>
    );
  }

  if (order.viewerRole === "SELLER") {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center shadow-xs">
        <h1 className="text-lg font-bold text-stone-900">
          Order {order.formattedOrderNumber} is an incoming shop order
        </h1>
        <p className="mt-1 text-sm text-stone-600">
          Manage this order from your Seller Studio dashboard.
        </p>
        <Link
          href={`/seller/orders/${order.id}`}
          className="mt-4 inline-block rounded-xl bg-orange-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-800"
        >
          Manage in Seller Orders
        </Link>
      </div>
    );
  }

  const isRevealed =
    order.status === "ACCEPTED" ||
    order.status === "READY" ||
    order.status === "COMPLETED";

  const isExpired =
    nowMs !== null && new Date(order.expiresAt).getTime() <= nowMs;
  const remainingWindow = formatRemainingWindow(order.expiresAt, nowMs);
  const canCancel =
    (order.status === "PENDING" && !isExpired) || order.status === "QUOTED";

  let sellerWhatsappHref: string | null = null;
  if (isRevealed && order.storefront.whatsappNumber) {
    try {
      sellerWhatsappHref = buildWhatsAppUrl({
        phoneE164: order.storefront.whatsappNumber,
        text: `Hi ${order.storefront.name}, regarding Order ${order.formattedOrderNumber}`,
      });
    } catch {
      sellerWhatsappHref = null;
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-stone-900">
                Order {order.formattedOrderNumber}
              </h1>
              <span
                className={`rounded-full px-3 py-0.5 text-xs font-semibold ${STATUS_BADGE_STYLES[order.status]}`}
              >
                {order.status}
              </span>
              <span className="rounded-full bg-stone-100 px-3 py-0.5 text-xs font-medium text-stone-700">
                {PAYMENT_STATUS_LABELS[order.paymentStatus]}
              </span>
            </div>
            <p className="mt-1 text-sm text-stone-600">
              Shop:{" "}
              <Link
                href={`/store/${order.storefront.slug}`}
                className="font-semibold text-orange-800 hover:underline"
              >
                {order.storefront.name}
              </Link>{" "}
              ({order.storefront.locality})
            </p>
            <p className="mt-0.5 text-xs text-stone-500">
              Placed on {formatDateTime(order.createdAt)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void fetchOrder()}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            Refresh Status
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
          >
            {error}
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800"
          >
            {notice}
          </div>
        )}

        <div className="mt-5 rounded-xl border border-orange-100 bg-orange-50/70 p-4 text-sm">
          <h2 className="font-bold text-stone-900">What happens next</h2>
          {order.status === "PENDING" && (
            <div className="mt-1 space-y-1 text-xs text-stone-700">
              <p>
                {order.fulfillmentType === "DELIVERY" ? "Your delivery request is with the seller. Contact and payment details unlock after acceptance." : <>
                We sent your pickup request to {order.storefront.name}. Once the
                seller accepts, you will unlock their WhatsApp contact, exact
                pickup address, and UPI details (if applicable).</>}
              </p>
              <p className="font-semibold text-amber-900">
                24-hour seller acceptance deadline: {formatDateTime(order.expiresAt)}
                {remainingWindow ? ` (${remainingWindow})` : ""}
              </p>
            </div>
          )}
          {order.status === "QUOTED" && (
            <p className="mt-1 text-xs text-stone-700">
              Your quote request is awaiting confirmation from the seller.
            </p>
          )}
          {order.status === "ACCEPTED" && (
            <p className="mt-1 text-xs text-stone-700">
              The seller accepted your order! Complete any upfront UPI payment
              below (if applicable) and coordinate {order.fulfillmentType === "DELIVERY" ? "delivery" : "pickup"} timing with the seller.
            </p>
          )}
          {order.status === "READY" && (
            <p className="mt-1 text-xs font-medium text-emerald-800">
              {order.fulfillmentType === "DELIVERY" ? "Your order is ready for delivery. The seller will arrange delivery to your address." : <>
              Your order is packed and ready for pickup! Please head to the
              pickup address below and pay any remaining balance directly to the
              seller.</>}
            </p>
          )}
          {order.status === "COMPLETED" && (
            <p className="mt-1 text-xs text-stone-700">
              This order is completed. Thank you for supporting a local
              business on UdyamSaheli!
            </p>
          )}
          {order.status === "CANCELLED" && (
            <div className="mt-1 space-y-1 text-xs text-red-800">
              <p>
                This order was cancelled
                {order.cancelledBy
                  ? ` by ${
                      order.cancelledBy === "CUSTOMER"
                        ? "you"
                        : order.cancelledBy === "SELLER"
                          ? "the seller"
                          : "the system (24-hour acceptance window expired)"
                    }`
                  : ""}
                {order.cancelledAt ? ` on ${formatDateTime(order.cancelledAt)}` : ""}.
              </p>
              {order.cancelReason && (
                <p className="font-medium">Reason: {order.cancelReason}</p>
              )}
            </div>
          )}
        </div>
      </div>

      <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
        <h2 className="text-base font-bold text-stone-900">{order.fulfillmentType === "DELIVERY" ? "Delivery" : "Pickup"} Details &amp; Contact</h2>
        <div className="mt-3 space-y-3 text-sm">
          <div>
            <p className="text-xs font-medium text-stone-500">Locality</p>
            <p className="text-stone-900">{order.storefront.locality}</p>
          </div>

          {order.fulfillmentType === "DELIVERY" ? (
            <div>
              <p className="text-xs font-medium text-stone-500">Your delivery address</p>
              <p>{order.deliveryAddress} · {order.deliveryPincode}</p>
              <p>Delivery fee included in total: ₹{formatPaiseToUpiRupees(order.deliveryFeePaise ?? 0)}</p>
            </div>
          ) : order.storefront.fullAddress ? (
            <div>
              <p className="text-xs font-medium text-stone-500">Full Pickup Address</p>
              <p className="font-medium text-stone-900">
                {order.storefront.fullAddress}
                {order.storefront.landmark
                  ? ` (Near ${order.storefront.landmark})`
                  : ""}
              </p>
            </div>
          ) : (
            <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600">
              Home-based seller • Exact pickup address and landmark unlock once
              the seller accepts your order.
            </div>
          )}

          {order.preferredPickupTime && (
            <div>
              <p className="text-xs font-medium text-stone-500">Preferred {order.fulfillmentType === "DELIVERY" ? "Delivery" : "Pickup"} Time</p>
              <p className="text-stone-900">{order.preferredPickupTime}</p>
            </div>
          )}

          {order.notes && (
            <div>
              <p className="text-xs font-medium text-stone-500">Your Notes</p>
              <p className="text-stone-900">{order.notes}</p>
            </div>
          )}

          {sellerWhatsappHref && (
            <div className="pt-1">
              <a
                href={sellerWhatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                Chat with Seller on WhatsApp
              </a>
            </div>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
        <h2 className="text-base font-bold text-stone-900">Items &amp; Payment Split</h2>
        <ul className="mt-3 divide-y divide-stone-100 text-sm">
          {order.items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3 py-2.5"
            >
              <div>
                <p className="font-medium text-stone-900">{item.titleSnapshot}</p>
                <p className="text-xs text-stone-500">
                  Qty {item.quantity} × ₹{formatPaiseToUpiRupees(item.unitPricePaise)}
                </p>
              </div>
              <span className="font-semibold text-stone-900">
                ₹{formatPaiseToUpiRupees(item.unitPricePaise * item.quantity)}
              </span>
            </li>
          ))}
        </ul>

        <div className="mt-4 space-y-1.5 border-t border-stone-200 pt-3 text-xs">
          <div className="flex justify-between text-stone-600">
            <span>Payment Policy</span>
            <span className="font-medium text-stone-900">
              {order.fulfillmentType === "DELIVERY" && order.paymentPolicySnapshot === "FULL_ON_PICKUP" ? "Pay on delivery" : formatPaymentPolicyLabel(
                order.paymentPolicySnapshot,
                order.advancePercentSnapshot
              ).replace("on Pickup", order.fulfillmentType === "DELIVERY" ? "on delivery" : "on Pickup")}
            </span>
          </div>
          {order.upfrontPaise !== null && (
            <div className="flex justify-between text-stone-600">
              <span>Upfront Amount</span>
              <span className="font-semibold text-stone-900">
                ₹{formatPaiseToUpiRupees(order.upfrontPaise)}
              </span>
            </div>
          )}
          {order.remainingPaise !== null && (
            <div className="flex justify-between text-stone-600">
              <span>{order.fulfillmentType === "DELIVERY" ? "Due on delivery" : "Due on Pickup"}</span>
              <span className="font-semibold text-stone-900">
                ₹{formatPaiseToUpiRupees(order.remainingPaise)}
              </span>
            </div>
          )}
          {order.totalPaise !== null && (
            <div className="flex justify-between pt-1 text-sm font-bold text-stone-900">
              <span>Order Total</span>
              <span>₹{formatPaiseToUpiRupees(order.totalPaise)}</span>
            </div>
          )}
        </div>

        {isRevealed &&
          order.paymentStatus === "UNPAID" &&
          order.storefront.upiId &&
          order.paymentPolicySnapshot !== "FULL_ON_PICKUP" && (
            <div className="mt-5 space-y-3 rounded-xl border border-orange-200 bg-orange-50/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-stone-700">
                    Pay Upfront directly to Seller UPI
                  </p>
                  <p className="font-mono text-sm font-bold text-stone-900">
                    {order.storefront.upiId}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyUpi(order.storefront.upiId!)}
                  className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  {copiedUpi ? "Copied!" : "Copy UPI ID"}
                </button>
              </div>

              {upiUri && (
                <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
                  {upiQrDataUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={upiQrDataUrl}
                      alt={`UPI Payment QR Code for ${order.formattedOrderNumber}`}
                      className="h-44 w-44 rounded-xl border border-stone-200 bg-white p-2"
                    />
                  )}
                  <div className="space-y-2">
                    <a
                      href={upiUri}
                      className="inline-block rounded-xl bg-orange-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-orange-800"
                    >
                      Pay ₹
                      {order.upfrontPaise !== null
                        ? formatPaiseToUpiRupees(order.upfrontPaise)
                        : ""}{" "}
                      via UPI App
                    </a>
                    <p className="text-xs text-stone-600">
                      Scan the QR or tap the button to pay directly to the
                      seller. Share your payment screenshot on WhatsApp if
                      helpful.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

        <p className="mt-4 text-xs text-stone-500">
          UdyamSaheli is an intermediary and does not hold or refund payments.
        </p>
      </section>

      {canCancel && (
        <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
          <h2 className="text-base font-bold text-stone-900">Cancel Order</h2>
          <p className="mt-1 text-xs text-stone-600">
            You can cancel this order while it is still {order.status.toLowerCase()}.
          </p>
          <form onSubmit={handleCancelOrder} className="mt-3 space-y-3">
            <div>
              <label
                htmlFor="customer-cancel-reason"
                className="block text-xs font-medium text-stone-700"
              >
                Reason for cancelling (optional)
              </label>
              <input
                id="customer-cancel-reason"
                type="text"
                maxLength={300}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Change of plans"
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={cancelling}
              className="rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {cancelling ? "Cancelling..." : "Cancel Order"}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
