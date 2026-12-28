"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { OrderStatus } from "@prisma/client";
import { safeParseJson } from "@/lib/client-fetch";
import { formatPaiseToUpiRupees } from "@/lib/shared-domain";
import type {
  OrderDto,
  SellerOrderDto,
} from "@/lib/order-dto";
import { SellerAlertBanner } from "@/components/seller/SellerAlertBanner";

type SellerFilter =
  | "ALL"
  | "PENDING"
  | "ACCEPTED"
  | "READY"
  | "COMPLETED"
  | "CANCELLED";

interface MeResponse {
  storefront?: {
    id: string;
    slug: string;
    isActive: boolean;
    whatsappNumber: string | null;
  } | null;
  error?: string;
}

interface OrdersListResponse {
  orders?: OrderDto[];
  nextCursor?: string | null;
  error?: string;
}

interface BlockedCustomerDto {
  id: string;
  storefrontId: string;
  customerId: string | null;
  customerPhone: string | null;
  reason: string;
  createdAt: string;
}

interface BlockedCustomersListResponse {
  blockedCustomers?: BlockedCustomerDto[];
  error?: string;
}

interface BlockCustomerPostResponse {
  blockedCustomer?: BlockedCustomerDto;
  cancelledOrderIds?: string[];
  error?: string;
}

const FILTER_TABS: ReadonlyArray<SellerFilter> = [
  "ALL",
  "PENDING",
  "ACCEPTED",
  "READY",
  "COMPLETED",
  "CANCELLED",
];

const STATUS_BADGE_STYLES: Record<OrderStatus, string> = {
  PENDING: "bg-amber-100 text-amber-900",
  QUOTED: "bg-sky-100 text-sky-900",
  ACCEPTED: "bg-orange-100 text-orange-900",
  READY: "bg-emerald-100 text-emerald-900",
  COMPLETED: "bg-stone-200 text-stone-800",
  CANCELLED: "bg-red-100 text-red-800",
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

function extractSellerOrders(orders: OrderDto[]): SellerOrderDto[] {
  return orders.filter((o): o is SellerOrderDto => o.viewerRole === "SELLER");
}

export function SellerOrdersClient() {
  const t = useTranslations("common.sellerOrders");
  const tCommon = useTranslations("common");

  const [loading, setLoading] = useState(true);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unauth, setUnauth] = useState(false);
  const [hasStore, setHasStore] = useState(false);
  const [deactivated, setDeactivated] = useState(false);

  const [filter, setFilter] = useState<SellerFilter>("ALL");
  const [orders, setOrders] = useState<SellerOrderDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  const [blockedCustomers, setBlockedCustomers] = useState<
    BlockedCustomerDto[]
  >([]);
  const [blockPhone, setBlockPhone] = useState("");
  const [blockReason, setBlockReason] = useState("");
  const [blocking, setBlocking] = useState(false);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const fetchSeqRef = useRef(0);

  const fetchOrdersPage = useCallback(
    async (
      selectedFilter: SellerFilter,
      cursor: string | null,
      append: boolean
    ) => {
      const seq = ++fetchSeqRef.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoadingOrders(true);
      }
      setError(null);

      try {
        const params = new URLSearchParams({ role: "seller", limit: "20" });
        if (selectedFilter !== "ALL") {
          params.set("status", selectedFilter);
        }
        if (cursor) {
          params.set("cursor", cursor);
        }

        const res = await fetch(`/api/v1/orders?${params.toString()}`);
        if (seq !== fetchSeqRef.current) return;
        if (
          res.status === 401 ||
          (res.redirected && res.url.includes("/sign-in"))
        ) {
          setUnauth(true);
          return;
        }
        const data = await safeParseJson<OrdersListResponse>(res);
        if (seq !== fetchSeqRef.current) return;
        if (!res.ok || !data) {
          setError(data?.error || t("errors.loadFailed"));
          return;
        }

        const incoming = extractSellerOrders(data.orders ?? []);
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
        if (seq !== fetchSeqRef.current) return;
        setError(t("errors.loadFailed"));
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoadingOrders(false);
          setLoadingMore(false);
        }
      }
    },
    [t]
  );

  const refreshBlockedCustomers = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/seller/blocked-customers");
      if (res.status === 401) {
        setUnauth(true);
        return;
      }
      const data = await safeParseJson<BlockedCustomersListResponse>(res);
      if (res.ok && data?.blockedCustomers) {
        setBlockedCustomers(data.blockedCustomers);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    let active = true;

    async function loadInitial() {
      try {
        const meRes = await fetch("/api/v1/me");
        if (!active) return;

        if (
          meRes.status === 401 ||
          (meRes.redirected && meRes.url.includes("/sign-in"))
        ) {
          setUnauth(true);
          return;
        }

        const meData = await safeParseJson<MeResponse>(meRes);
        if (!active) return;

        if (!meRes.ok) {
          setError(meData?.error || t("errors.loadFailed"));
          return;
        }

        if (!meData?.storefront) {
          setHasStore(false);
          return;
        }

        setHasStore(true);

        if (meData.storefront.isActive === false) {
          setDeactivated(true);
          return;
        }

        const [ordersRes, blockedRes] = await Promise.all([
          fetch("/api/v1/orders?role=seller&limit=20"),
          fetch("/api/v1/seller/blocked-customers"),
        ]);
        if (!active) return;

        if (ordersRes.status === 401 || blockedRes.status === 401) {
          setUnauth(true);
          return;
        }

        const [ordersData, blockedData] = await Promise.all([
          safeParseJson<OrdersListResponse>(ordersRes),
          safeParseJson<BlockedCustomersListResponse>(blockedRes),
        ]);
        if (!active) return;

        if (!ordersRes.ok || !ordersData) {
          setError(ordersData?.error || t("errors.loadFailed"));
        } else {
          const loaded = extractSellerOrders(ordersData.orders ?? []);
          setOrders(loaded);
          setNextCursor(ordersData.nextCursor ?? null);
        }

        if (blockedRes.ok && blockedData?.blockedCustomers) {
          setBlockedCustomers(blockedData.blockedCustomers);
        }
      } catch {
        if (active) setError(t("errors.loadFailed"));
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadInitial();
    return () => {
      active = false;
    };
  }, [t]);

  async function handleFilterChange(nextFilter: SellerFilter) {
    if (nextFilter === filter) return;
    setFilter(nextFilter);
    setNextCursor(null);
    await fetchOrdersPage(nextFilter, null, false);
  }

  async function handleBlockByPhone(e: React.FormEvent) {
    e.preventDefault();
    if (blocking) return;
    setError(null);
    setMessage(null);

    const trimmedPhone = blockPhone.trim();
    if (!trimmedPhone) {
      setError(t("errors.phoneOrIdRequired"));
      return;
    }

    setBlocking(true);
    try {
      const res = await fetch("/api/v1/seller/blocked-customers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerPhone: trimmedPhone,
          ...(blockReason.trim() ? { reason: blockReason.trim() } : {}),
        }),
      });

      if (res.status === 401) {
        setUnauth(true);
        return;
      }

      const data = await safeParseJson<BlockCustomerPostResponse>(res);
      if (!res.ok || !data?.blockedCustomer) {
        setError(data?.error || t("errors.blockFailed"));
        return;
      }

      setBlockPhone("");
      setBlockReason("");
      const cancelledCount = data.cancelledOrderIds?.length ?? 0;
      setMessage(
        cancelledCount > 0
          ? t("messages.customerBlockedWithCount", { count: cancelledCount })
          : t("messages.customerBlocked")
      );
      await Promise.all([
        refreshBlockedCustomers(),
        fetchOrdersPage(filter, null, false),
      ]);
    } catch {
      setError(t("errors.blockFailed"));
    } finally {
      setBlocking(false);
    }
  }

  async function handleUnblock(id: string) {
    if (unblockingId) return;
    setUnblockingId(id);
    setError(null);
    setMessage(null);

    try {
      const res = await fetch(
        `/api/v1/seller/blocked-customers/${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      if (res.status === 401) {
        setUnauth(true);
        return;
      }
      const data = await safeParseJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok || !data?.ok) {
        setError(data?.error || t("errors.unblockFailed"));
        return;
      }
      setBlockedCustomers((prev) => prev.filter((item) => item.id !== id));
      setMessage(t("messages.customerUnblocked"));
    } catch {
      setError(t("errors.unblockFailed"));
    } finally {
      setUnblockingId(null);
    }
  }

  if (loading) {
    return <p className="text-sm text-stone-500">{t("loading")}</p>;
  }

  if (unauth) {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center">
        <h1 className="text-lg font-bold text-stone-900">
          {t("unauth.title")}
        </h1>
        <p className="mt-1 text-sm text-stone-600">
          {t("unauth.description")}
        </p>
        <Link
          href="/sign-in?redirect_url=%2Fseller%2Forders"
          className="mt-4 inline-block rounded-xl bg-orange-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-800"
        >
          {tCommon("signIn")}
        </Link>
      </div>
    );
  }

  if (!hasStore) {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center">
        <p className="text-sm text-stone-600">{t("noStore.message")}</p>
        <Link
          href="/seller/profile"
          className="mt-3 inline-block rounded-xl bg-orange-700 px-5 py-2 text-sm font-semibold text-white"
        >
          {tCommon("createBusinessProfile")}
        </Link>
      </div>
    );
  }

  if (deactivated) {
    return (
      <div className="rounded-2xl border border-red-200 bg-white p-6 text-center">
        <p className="text-sm font-medium text-red-800">
          {t("deactivated.message")}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SellerAlertBanner />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-stone-900">
            {t("header.title")}
          </h1>
          <p className="text-xs text-stone-500">{t("header.subtitle")}</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-stone-100 px-3 py-1 text-xs font-semibold text-stone-700">
            {t("header.count", { count: orders.length })}
          </span>
          <button
            type="button"
            onClick={() => void fetchOrdersPage(filter, null, false)}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            {t("header.refresh")}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {FILTER_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => void handleFilterChange(tab)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              filter === tab
                ? "bg-orange-700 text-white"
                : "border border-stone-300 bg-white text-stone-700 hover:bg-stone-50"
            }`}
          >
            {t(`filters.${tab}`)}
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

      {message && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {message}
        </div>
      )}

      {loadingOrders ? (
        <p className="text-sm text-stone-500">{t("loading")}</p>
      ) : orders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500">
          {filter === "ALL" ? t("empty.all") : t("empty.filtered")}
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const totalQty = order.items.reduce((sum, i) => sum + i.quantity, 0);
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
                        {t(`statuses.${order.status}`)}
                      </span>
                      <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-medium text-stone-700">
                        {t(`paymentStatuses.${order.paymentStatus}`)}
                      </span>

                    </div>
                    <p className="text-sm font-semibold text-stone-900">
                      {order.customerName} · {t("detail.customerPhone")}: {order.customerPhone}
                    </p>
                    <p className="text-xs text-stone-500">
                      {t("card.createdAt", {
                        time: formatDateTime(order.createdAt),
                      })}
                      {order.status === "PENDING"
                        ? ` • ${t("card.expiresAt", {
                            time: formatDateTime(order.expiresAt),
                          })}`
                        : ""}
                    </p>
                    {order.preferredPickupTime && (
                      <p className="text-xs text-stone-600">
                        {order.fulfillmentType === "DELIVERY" ? "Delivery: " + order.preferredPickupTime : t("card.pickupTime", {
                          time: order.preferredPickupTime,
                        })}
                      </p>
                    )}
                  </div>

                  <div className="text-right">
                    <p className="text-xs text-stone-500">{t("card.total")}</p>
                    <p className="text-base font-bold text-stone-900">
                      {order.totalPaise !== null
                        ? `₹${formatPaiseToUpiRupees(order.totalPaise)}`
                        : "—"}
                    </p>
                    <p className="text-xs text-stone-500">
                      {t("card.itemCount", { count: totalQty })}
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex justify-end border-t border-stone-100 pt-3">
                  <Link
                    href={`/seller/orders/${order.id}`}
                    className="rounded-xl bg-orange-700 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-800"
                  >
                    {t("card.viewManage")}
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
                onClick={() => void fetchOrdersPage(filter, nextCursor, true)}
                className="rounded-xl border border-stone-300 bg-white px-5 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
              >
                {loadingMore ? t("card.loadingMore") : t("card.loadMore")}
              </button>
            </div>
          )}
        </div>
      )}

      <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
        <div>
          <h2 className="text-base font-bold text-stone-900">
            {t("blocked.heading")}
          </h2>
          <p className="text-xs text-stone-500">{t("blocked.subtitle")}</p>
        </div>

        <form
          onSubmit={handleBlockByPhone}
          className="grid gap-2 sm:grid-cols-3"
        >
          <input
            type="tel"
            value={blockPhone}
            onChange={(e) => setBlockPhone(e.target.value)}
            placeholder={t("blocked.phonePlaceholder")}
            className="rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
          />
          <input
            type="text"
            maxLength={300}
            value={blockReason}
            onChange={(e) => setBlockReason(e.target.value)}
            placeholder={t("blocked.reasonPlaceholder")}
            className="rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={blocking}
            className="rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            {blocking ? t("blocked.blocking") : t("blocked.blockButton")}
          </button>
        </form>

        {blockedCustomers.length === 0 ? (
          <p className="text-xs text-stone-500">{t("blocked.empty")}</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {blockedCustomers.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
              >
                <div>
                  <p className="font-semibold text-stone-900">
                    {entry.customerPhone || entry.customerId}
                  </p>
                  <p className="text-stone-600">
                    {entry.reason
                      ? t("blocked.reasonLabel", { reason: entry.reason })
                      : t("blocked.noReason")}
                  </p>
                  <p className="text-stone-400">
                    {t("blocked.blockedAt", {
                      time: formatDateTime(entry.createdAt),
                    })}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={unblockingId === entry.id}
                  onClick={() => void handleUnblock(entry.id)}
                  className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                >
                  {unblockingId === entry.id
                    ? t("blocked.unblocking")
                    : t("blocked.unblock")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
