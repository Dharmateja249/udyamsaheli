"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { OrderStatus, PaymentStatus } from "@prisma/client";
import { safeParseJson } from "@/lib/client-fetch";
import { formatPaiseToUpiRupees } from "@/lib/shared-domain";
import type { OrderDto } from "@/lib/order-dto";

type OrderFilter = "ALL" | "PENDING" | "ACCEPTED" | "READY" | "COMPLETED" | "CANCELLED";

interface OrdersListResponse {
  orders?: OrderDto[];
  nextCursor?: string | null;
  error?: string;
}

const FILTER_TABS: ReadonlyArray<{ value: OrderFilter; label: string }> = [
  { value: "ALL", label: "All" },
  { value: "PENDING", label: "Pending" },
  { value: "ACCEPTED", label: "Accepted" },
  { value: "READY", label: "Ready" },
  { value: "COMPLETED", label: "Completed" },
  { value: "CANCELLED", label: "Cancelled" },
];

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
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function CustomerOrdersListClient() {
  const [filter, setFilter] = useState<OrderFilter>("ALL");
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unauth, setUnauth] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = useCallback(
    async (selectedFilter: OrderFilter, cursor: string | null, append: boolean) => {
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const params = new URLSearchParams({ role: "customer", limit: "20" });
        if (selectedFilter !== "ALL") {
          params.set("status", selectedFilter);
        }
        if (cursor) {
          params.set("cursor", cursor);
        }

        const res = await fetch(`/api/v1/orders?${params.toString()}`);
        if (res.status === 401 || (res.redirected && res.url.includes("/sign-in"))) {
          setUnauth(true);
          return;
        }

        const data = await safeParseJson<OrdersListResponse>(res);
        if (!res.ok || !data) {
          setError(data?.error || "Unable to load your orders.");
          return;
        }

        const incoming = data.orders ?? [];
        setOrders((prev) => {
          if (!append) return incoming;
          const seen = new Set(prev.map((o) => o.id));
          const merged = [...prev];
          for (const item of incoming) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
        setNextCursor(data.nextCursor ?? null);
      } catch {
        setError("Unable to load your orders. Please try again.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    []
  );

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ role: "customer", limit: "20" });
    if (filter !== "ALL") {
      params.set("status", filter);
    }

    fetch(`/api/v1/orders?${params.toString()}`)
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401 || (res.redirected && res.url.includes("/sign-in"))) {
          setUnauth(true);
          return;
        }
        const data = await safeParseJson<OrdersListResponse>(res);
        if (!active) return;
        if (!res.ok || !data) {
          setError(data?.error || "Unable to load your orders.");
          return;
        }
        setOrders(data.orders ?? []);
        setNextCursor(data.nextCursor ?? null);
      })
      .catch(() => {
        if (active) {
          setError("Unable to load your orders. Please try again.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [filter]);

  if (unauth) {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center shadow-xs">
        <h1 className="text-lg font-bold text-stone-900">Sign in to view your orders</h1>
        <p className="mt-1 text-sm text-stone-600">
          Sign in with the account you used at checkout to track your orders.
        </p>
        <Link
          href="/sign-in?redirect_url=%2Forders"
          className="mt-4 inline-block rounded-xl bg-orange-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-800"
        >
          Sign In
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-stone-900">My Orders</h1>
          <p className="text-xs text-stone-500">
            Track requests, unlock shop details once accepted, and coordinate with sellers.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOrders(filter, null, false)}
          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
        >
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {FILTER_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            onClick={() => {
              if (tab.value !== filter) {
                setLoading(true);
                setError(null);
                setNextCursor(null);
                setFilter(tab.value);
              }
            }}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              filter === tab.value
                ? "bg-orange-700 text-white"
                : "border border-stone-300 bg-white text-stone-700 hover:bg-stone-50"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-stone-500">Loading your orders...</p>
      ) : orders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500">
          {filter === "ALL"
            ? "You haven't placed any orders yet."
            : `No ${filter.toLowerCase()} orders found.`}
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const itemCount = order.items.reduce((sum, i) => sum + i.quantity, 0);
            const itemPreview = order.items
              .slice(0, 2)
              .map((i) => `${i.titleSnapshot} × ${i.quantity}`)
              .join(", ");
            const extraCount = order.items.length - 2;

            return (
              <article
                key={order.id}
                className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-stone-900">
                        {order.formattedOrderNumber} · {order.fulfillmentType === "DELIVERY" ? "Delivery" : "Pickup"}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE_STYLES[order.status]}`}
                      >
                        {order.status}
                      </span>
                      <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-medium text-stone-700">
                        {PAYMENT_STATUS_LABELS[order.paymentStatus]}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-orange-800">
                      {order.storefront.name}
                    </p>
                    <p className="text-xs text-stone-500">
                      {order.storefront.locality} • Placed {formatDateTime(order.createdAt)}
                    </p>
                  </div>

                  <div className="text-right">
                    <p className="text-base font-bold text-stone-900">
                      {order.totalPaise !== null
                        ? `₹${formatPaiseToUpiRupees(order.totalPaise)}`
                        : "Quote pending"}
                    </p>
                    <p className="text-xs text-stone-500">
                      {itemCount} item{itemCount === 1 ? "" : "s"}
                    </p>
                  </div>
                </div>

                <p className="mt-3 text-xs text-stone-600">
                  {itemPreview}
                  {extraCount > 0 ? ` + ${extraCount} more` : ""}
                </p>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-3">
                  <Link
                    href={`/store/${order.storefront.slug}`}
                    className="text-xs font-medium text-stone-500 hover:text-stone-800 hover:underline"
                  >
                    Visit Shop
                  </Link>
                  <Link
                    href={`/orders/${order.id}`}
                    className="rounded-xl bg-orange-700 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-800"
                  >
                    View Order Details
                  </Link>
                </div>
              </article>
            );
          })}

          {nextCursor && (
            <div className="pt-2 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadOrders(filter, nextCursor, true)}
                className="rounded-xl border border-stone-300 bg-white px-5 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
              >
                {loadingMore ? "Loading..." : "Load More Orders"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
