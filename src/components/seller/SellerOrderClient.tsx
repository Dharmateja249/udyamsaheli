"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { OrderStatus, PaymentStatus } from "@prisma/client";
import { safeParseJson } from "@/lib/client-fetch";
import { buildWhatsAppUrl, formatPaiseToUpiRupees } from "@/lib/shared-domain";
import type { OrderDto, SellerOrderDto } from "@/lib/order-dto";
import { SellerAlertBanner } from "@/components/seller/SellerAlertBanner";

interface OrderDetailResponse {
  order?: OrderDto;
  error?: string;
}


interface BlockCustomerResponse {
  blockedCustomer?: { id: string };
  cancelledOrderIds?: string[];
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

export function SellerOrderClient({ orderId }: { orderId: string }) {
  const t = useTranslations("common.sellerOrders");
  const tCommon = useTranslations("common");

  const [order, setOrder] = useState<OrderDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [unauth, setUnauth] = useState(false);
  const [notFound, setNotFound] = useState(false);

  const [cancelReason, setCancelReason] = useState("");
  const [refundNote, setRefundNote] = useState("");
  const [blockReason, setBlockReason] = useState("");

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const reloadOrder = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}`);
      if (
        res.status === 401 ||
        (res.redirected && res.url.includes("/sign-in"))
      ) {
        setUnauth(true);
        return;
      }
      if (res.status === 404) {
        setNotFound(true);
        return;
      }
      const data = await safeParseJson<OrderDetailResponse>(res);
      if (res.ok && data?.order) {
        setOrder(data.order);
        if (data.order.viewerRole === "SELLER") {
          setRefundNote(data.order.refundNote ?? "");
        }
      }
    } catch {
      // Keep existing state on reload error
    }
  }, [orderId]);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        const orderRes = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}`);
        if (!active) return;

        if (
          orderRes.status === 401 ||
          (orderRes.redirected && orderRes.url.includes("/sign-in"))
        ) {
          setUnauth(true);
          return;
        }
        if (orderRes.status === 404) {
          setNotFound(true);
          return;
        }

        const orderData = await safeParseJson<OrderDetailResponse>(orderRes);
        if (!active) return;

        if (!orderRes.ok || !orderData?.order) {
          setError(orderData?.error || t("errors.loadFailed"));
          return;
        }

        setOrder(orderData.order);
        if (orderData.order.viewerRole === "SELLER") {
          setRefundNote(orderData.order.refundNote ?? "");
        }

      } catch {
        if (active) setError(t("errors.loadFailed"));
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [orderId, t]);

  async function runOrderAction(
    actionName: string,
    endpoint: string,
    payload: Record<string, unknown> | null,
    successMessage: string
  ) {
    if (!order || busyAction) return;
    setBusyAction(actionName);
    setError(null);
    setMessage(null);

    try {
      const res = await fetch(
        `/api/v1/orders/${encodeURIComponent(order.id)}/${endpoint}`,
        {
          method: "POST",
          ...(payload
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(payload),
              }
            : {}),
        }
      );

      if (res.status === 401) {
        setUnauth(true);
        return;
      }

      const data = await safeParseJson<OrderDetailResponse>(res);
      if (res.status === 410) {
        setError(data?.error || t("errors.expiredGone"));
        await reloadOrder();
        return;
      }
      if (res.status === 409) {
        setError(data?.error || t("errors.conflict"));
        await reloadOrder();
        return;
      }
      if (!res.ok || !data?.order) {
        setError(data?.error || t("errors.actionFailed"));
        return;
      }

      setOrder(data.order);
      if (data.order.viewerRole === "SELLER") {
        setRefundNote(data.order.refundNote ?? "");
      }
      setMessage(successMessage);
    } catch {
      setError(t("errors.actionFailed"));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleBlockCustomer(e: React.FormEvent) {
    e.preventDefault();
    if (!order || order.viewerRole !== "SELLER" || busyAction) return;
    setBusyAction("block");
    setError(null);
    setMessage(null);

    try {
      const res = await fetch("/api/v1/seller/blocked-customers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          orderId: order.id,
          ...(blockReason.trim() ? { reason: blockReason.trim() } : {}),
        }),
      });
      if (res.status === 401) {
        setUnauth(true);
        return;
      }
      const data = await safeParseJson<BlockCustomerResponse>(res);
      if (!res.ok || !data?.blockedCustomer) {
        setError(data?.error || t("errors.blockFailed"));
        return;
      }
      setBlockReason("");
      const cancelledCount = data.cancelledOrderIds?.length ?? 0;
      setMessage(
        cancelledCount > 0
          ? t("messages.customerBlockedWithCount", { count: cancelledCount })
          : t("messages.customerBlocked")
      );
      await reloadOrder();
    } catch {
      setError(t("errors.blockFailed"));
    } finally {
      setBusyAction(null);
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
          href={`/sign-in?redirect_url=${encodeURIComponent(`/seller/orders/${orderId}`)}`}
          className="mt-4 inline-block rounded-xl bg-orange-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-800"
        >
          {tCommon("signIn")}
        </Link>
      </div>
    );
  }

  if (notFound || !order) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-white p-6 text-center">
        <p className="text-sm font-semibold text-stone-900">
          {t("errors.orderNotFound")}
        </p>
        <Link
          href="/seller/orders"
          className="mt-3 inline-block rounded-xl bg-orange-700 px-4 py-2 text-xs font-semibold text-white"
        >
          {t("detail.backToOrders")}
        </Link>
      </div>
    );
  }

  if (order.viewerRole === "CUSTOMER") {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center">
        <p className="text-sm font-medium text-stone-800">
          {t("detail.wrongRoleNotice")}
        </p>
        <Link
          href={`/orders/${order.id}`}
          className="mt-3 inline-block rounded-xl bg-orange-700 px-4 py-2 text-xs font-semibold text-white"
        >
          {t("detail.viewAsCustomer")}
        </Link>
      </div>
    );
  }

  const sellerOrder: SellerOrderDto = order;
  const delivery = sellerOrder.fulfillmentType === "DELIVERY";
  const canCancel =
    sellerOrder.status === "PENDING" ||
    sellerOrder.status === "QUOTED" ||
    sellerOrder.status === "ACCEPTED" ||
    sellerOrder.status === "READY";
  const canMarkPaymentStatus =
    sellerOrder.status === "ACCEPTED" ||
    sellerOrder.status === "READY" ||
    sellerOrder.status === "COMPLETED";
  const hasRequiredPayment =
    sellerOrder.paymentPolicySnapshot === "FULL_ON_PICKUP" ||
    sellerOrder.paymentStatus === "PAID" ||
    (sellerOrder.paymentPolicySnapshot === "ADVANCE_PERCENT" && sellerOrder.paymentStatus === "ADVANCE_PAID");
  const canSaveRefundNote =
    canMarkPaymentStatus || sellerOrder.status === "CANCELLED";

  let whatsappHref: string | null = null;
  try {
    whatsappHref = buildWhatsAppUrl({
      phoneE164: sellerOrder.customerPhone,
      text: t("detail.whatsappPrefill", {
        orderNumber: sellerOrder.formattedOrderNumber,
        shopName: sellerOrder.storefront.name,
      }),
    });
  } catch {
    whatsappHref = null;
  }

  return (
    <div className="space-y-6">
      <SellerAlertBanner />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/seller/orders"
          className="text-xs font-semibold text-orange-800 hover:underline"
        >
          {t("detail.backToOrders")}
        </Link>
        <button
          type="button"
          onClick={() => void reloadOrder()}
          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
        >
          {t("header.refresh")}
        </button>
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

      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-stone-900">
              {t("detail.orderHeading", {
                orderNumber: sellerOrder.formattedOrderNumber,
              })}
            </h1>
            <span
              className={`rounded-full px-3 py-0.5 text-xs font-semibold ${STATUS_BADGE_STYLES[sellerOrder.status]}`}
            >
              {t(`statuses.${sellerOrder.status}`)}
            </span>
            <span className="rounded-full bg-stone-100 px-3 py-0.5 text-xs font-medium text-stone-700">
              {t(`paymentStatuses.${sellerOrder.paymentStatus}`)}
            </span>
          </div>
          <span className="text-xs text-stone-500">
            {t("card.createdAt", {
              time: formatDateTime(sellerOrder.createdAt),
            })}
          </span>
        </div>

        <div className="mt-4 space-y-2 rounded-xl border border-stone-200 bg-stone-50 p-4 text-sm">
          <h2 className="text-xs font-bold uppercase tracking-wide text-stone-500">
            {t("detail.customerSection")}
          </h2>
          <p className="text-stone-900">
            <span className="font-medium">{t("detail.customerName")}:</span>{" "}
            {sellerOrder.customerName}
          </p>
          <p className="text-stone-900">
            <span className="font-medium">{t("detail.customerPhone")}:</span>{" "}
            {sellerOrder.customerPhone}
          </p>
          {whatsappHref && (
            <div className="pt-1">
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                {t("detail.messageOnWhatsapp")}
              </a>
            </div>
          )}
        </div>

        {sellerOrder.status === "CANCELLED" && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-900">
            {sellerOrder.cancelledBy && (
              <p className="font-semibold">
                {t("detail.cancelledInfo", {
                  actor: t(`detail.cancelledActors.${sellerOrder.cancelledBy}`),
                })}
              </p>
            )}
            {sellerOrder.cancelReason && (
              <p className="mt-1">
                {t("detail.cancelReasonDisplay", {
                  reason: sellerOrder.cancelReason,
                })}
              </p>
            )}
          </div>
        )}
      </div>

      <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
        <h2 className="text-base font-bold text-stone-900">
          {t("detail.itemsSection")}
        </h2>
        <ul className="mt-3 divide-y divide-stone-100 text-sm">
          {sellerOrder.items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3 py-2.5"
            >
              <div>
                <p className="font-medium text-stone-900">
                  {item.titleSnapshot}
                </p>
                <p className="text-xs text-stone-500">
                  {t("detail.itemQuantity", { qty: item.quantity })} × ₹
                  {formatPaiseToUpiRupees(item.unitPricePaise)}
                </p>
              </div>
              <span className="font-semibold text-stone-900">
                ₹{formatPaiseToUpiRupees(item.unitPricePaise * item.quantity)}
              </span>
            </li>
          ))}
        </ul>

        {delivery && (
          <section className="mt-4 rounded-xl bg-teal-50 p-4 text-sm">
            <h3 className="font-bold">Seller delivery · {sellerOrder.deliveryPincode}</h3>
            <p>Delivery fee included in total: ₹{formatPaiseToUpiRupees(sellerOrder.deliveryFeePaise ?? 0)}</p>
            <p className="break-words">{sellerOrder.deliveryAddress ||
              (sellerOrder.status === "PENDING" ? "Full address unlocks after you accept." : "Address hidden")}</p>
          </section>
        )}
        <div className="mt-4 grid gap-3 border-t border-stone-100 pt-4 text-xs sm:grid-cols-2">
          <div>
            <p className="font-semibold text-stone-500">
              {delivery ? "Preferred delivery time" : t("detail.pickupTimeLabel")}
            </p>
            <p className="mt-0.5 text-sm text-stone-900">
              {sellerOrder.preferredPickupTime || "—"}
            </p>
          </div>
          <div>
            <p className="font-semibold text-stone-500">
              {t("detail.notesLabel")}
            </p>
            <p className="mt-0.5 text-sm text-stone-900">
              {sellerOrder.notes || t("detail.noNotes")}
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
        <h2 className="text-base font-bold text-stone-900">
          {t("detail.actionsSection")}
        </h2>

        <div className="flex flex-wrap gap-2">
          {sellerOrder.status === "PENDING" && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runOrderAction(
                  "accept",
                  "accept",
                  null,
                  t("messages.accepted")
                )
              }
              className="rounded-xl bg-orange-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-orange-800 disabled:opacity-50"
            >
              {busyAction === "accept"
                ? t("detail.accepting")
                : t("detail.acceptOrder")}
            </button>
          )}

          {sellerOrder.status === "ACCEPTED" && hasRequiredPayment && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runOrderAction("ready", "ready", null, t("messages.ready"))
              }
              className="rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {busyAction === "ready"
                ? t("detail.markingReady")
                : delivery ? "Ready for delivery" : t("detail.markReady")}
            </button>
          )}

          {sellerOrder.status === "READY" && sellerOrder.paymentStatus === "PAID" && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runOrderAction(
                  "complete",
                  "complete",
                  null,
                  t("messages.completed")
                )
              }
              className="rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {busyAction === "complete"
                ? t("detail.completing")
                : t("detail.markCompleted")}
            </button>
          )}
        </div>

        {canCancel && (
          <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4">
            <h3 className="text-xs font-bold uppercase tracking-wide text-stone-700">
              {t("detail.cancelSectionTitle")}
            </h3>
            <div>
              <label
                htmlFor="seller-cancel-reason"
                className="block text-xs font-medium text-stone-700"
              >
                {t("detail.cancelReasonLabel")}
              </label>
              <input
                id="seller-cancel-reason"
                type="text"
                maxLength={300}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={t("detail.cancelReasonPlaceholder")}
                className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="seller-cancel-refund-note"
                className="block text-xs font-medium text-stone-700"
              >
                {t("detail.refundNoteLabel")}
              </label>
              <input
                id="seller-cancel-refund-note"
                type="text"
                maxLength={300}
                value={refundNote}
                onChange={(e) => setRefundNote(e.target.value)}
                placeholder={t("detail.refundNotePlaceholder")}
                className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
              />
            </div>
            <p className="text-xs text-stone-500">
              {t("detail.noPaymentsDisclaimer")}
            </p>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runOrderAction(
                  "cancel",
                  "cancel",
                  {
                    ...(cancelReason.trim()
                      ? { cancelReason: cancelReason.trim() }
                      : {}),
                    ...(refundNote.trim()
                      ? { refundNote: refundNote.trim() }
                      : {}),
                  },
                  t("messages.cancelled")
                )
              }
              className="rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              {busyAction === "cancel"
                ? t("detail.cancelling")
                : t("detail.cancelOrder")}
            </button>
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
        <h2 className="text-base font-bold text-stone-900">
          {t("detail.paymentSection")}
        </h2>
        <div className="space-y-1.5 text-xs">
          <div className="flex justify-between text-stone-600">
            <span>{t("detail.policyLabel")}</span>
            <span className="font-medium text-stone-900">
              {sellerOrder.paymentPolicySnapshot === "ADVANCE_PERCENT"
                ? t("paymentPolicies.ADVANCE_PERCENT", {
                    percent: sellerOrder.advancePercentSnapshot ?? 0,
                  })
                : t(`paymentPolicies.${sellerOrder.paymentPolicySnapshot}`)}
            </span>
          </div>
          {sellerOrder.upfrontPaise !== null && (
            <div className="flex justify-between text-stone-600">
              <span>{t("detail.upfrontLabel")}</span>
              <span className="font-semibold text-stone-900">
                ₹{formatPaiseToUpiRupees(sellerOrder.upfrontPaise)}
              </span>
            </div>
          )}
          {sellerOrder.remainingPaise !== null && (
            <div className="flex justify-between text-stone-600">
              <span>{t("detail.remainingLabel")}</span>
              <span className="font-semibold text-stone-900">
                ₹{formatPaiseToUpiRupees(sellerOrder.remainingPaise)}
              </span>
            </div>
          )}
          {sellerOrder.totalPaise !== null && (
            <div className="flex justify-between border-t border-stone-100 pt-2 text-sm font-bold text-stone-900">
              <span>{t("detail.totalLabel")}</span>
              <span>₹{formatPaiseToUpiRupees(sellerOrder.totalPaise)}</span>
            </div>
          )}
        </div>

        {(canMarkPaymentStatus || canSaveRefundNote) && (
          <div className="space-y-3 border-t border-stone-100 pt-3">
            {canMarkPaymentStatus && sellerOrder.paymentStatus !== "PAID" && (
              <div>
                <p className="mb-2 text-xs font-semibold text-stone-700">
                  {t("detail.paymentStatusLabel")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      {
                        status: "ADVANCE_PAID",
                        label: t("detail.markAdvancePaid"),
                      },
                      { status: "PAID", label: t("detail.markPaid") },
                    ] as Array<{ status: PaymentStatus; label: string }>
                  ).filter((opt) => opt.status === "PAID" ||
                    (sellerOrder.paymentPolicySnapshot === "ADVANCE_PERCENT" &&
                      sellerOrder.paymentStatus === "UNPAID")).map((opt) => (
                    <button
                      key={opt.status}
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => {
                        if (!window.confirm(t("detail.confirmReceipt", { status: opt.label }))) return;
                        void runOrderAction(
                          `pay-${opt.status}`,
                          "mark-paid",
                          {
                            paymentStatus: opt.status,
                            refundNote: refundNote.trim() || null,
                          },
                          t("messages.paymentUpdated")
                        );
                      }}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${
                        sellerOrder.paymentStatus === opt.status
                          ? "bg-orange-700 text-white"
                          : "border border-stone-300 bg-white text-stone-700 hover:bg-stone-50"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="seller-refund-note"
                className="block text-xs font-medium text-stone-700"
              >
                {t("detail.refundNoteLabel")}
              </label>
              <div className="mt-1 flex flex-wrap gap-2">
                <input
                  id="seller-refund-note"
                  type="text"
                  maxLength={300}
                  value={refundNote}
                  onChange={(e) => setRefundNote(e.target.value)}
                  placeholder={t("detail.refundNotePlaceholder")}
                  className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runOrderAction(
                      "save-note",
                      "mark-paid",
                      { refundNote: refundNote.trim() || null },
                      t("messages.paymentUpdated")
                    )
                  }
                  className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                >
                  {t("detail.saveRefundNote")}
                </button>
              </div>
            </div>

            <p className="text-xs text-stone-500">
              {t("detail.noPaymentsDisclaimer")}
            </p>
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
        <h2 className="text-base font-bold text-stone-900">
          {t("detail.timelineSection")}
        </h2>
        <div className="space-y-1 text-xs text-stone-600">
          <p>
            {t("detail.expiresAt", {
              time: formatDateTime(sellerOrder.expiresAt),
            })}
          </p>
          {sellerOrder.acceptedAt && (
            <p>
              {t("detail.acceptedAt", {
                time: formatDateTime(sellerOrder.acceptedAt),
              })}
            </p>
          )}
          {sellerOrder.readyAt && (
            <p>
              {t("detail.readyAt", {
                time: formatDateTime(sellerOrder.readyAt),
              })}
            </p>
          )}
          {sellerOrder.completedAt && (
            <p>
              {t("detail.completedAt", {
                time: formatDateTime(sellerOrder.completedAt),
              })}
            </p>
          )}
          {sellerOrder.cancelledAt && (
            <p>
              {t("detail.cancelledAt", {
                time: formatDateTime(sellerOrder.cancelledAt),
              })}
            </p>
          )}
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border border-red-200 bg-white p-5 shadow-xs sm:p-6">
        <h2 className="text-base font-bold text-stone-900">
          {t("detail.blockCustomerHeading")}
        </h2>
        <p className="text-xs text-stone-600">
          {t("detail.blockCustomerHint")}
        </p>
        <form onSubmit={handleBlockCustomer} className="flex flex-wrap gap-2">
          <input
            type="text"
            maxLength={300}
            value={blockReason}
            onChange={(e) => setBlockReason(e.target.value)}
            placeholder={t("detail.blockReasonPlaceholder")}
            className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busyAction !== null}
            className="rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            {busyAction === "block"
              ? t("detail.blocking")
              : t("detail.blockCustomerButton")}
          </button>
        </form>
      </section>
    </div>
  );
}
