"use client";

import { useState } from "react";
import Link from "next/link";
import { safeParseJson } from "@/lib/client-fetch";

interface StoreReportButtonProps {
  storefrontId: string;
  storeName: string;
}

function cleanReportInput(value: string): string {
  return value.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "").trim();
}

export function StoreReportButton({ storefrontId, storeName }: StoreReportButtonProps) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const visibleLen = cleanReportInput(reason).length;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setNeedsSignIn(false);

    const cleanedReason = cleanReportInput(reason);
    if (cleanedReason.length < 5) {
      setError("Please describe the issue in at least 5 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "STOREFRONT",
          targetId: storefrontId,
          reason: cleanedReason,
        }),
      });

      const data = await safeParseJson<{ report?: { id: string }; error?: string }>(res);

      if (res.status === 401) {
        setNeedsSignIn(true);
        setError("Please sign in to submit a report.");
        return;
      }

      if (res.status === 409) {
        setNotice(
          data?.error ||
            "You have already reported this shop. Our moderation team will review it."
        );
        return;
      }

      if (!res.ok) {
        setError(data?.error || "Failed to submit report. Please try again.");
        return;
      }

      setReason("");
      setNotice("Thank you. Your report has been submitted for review.");
    } catch {
      setError("Failed to submit report. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="store-report-panel"
        onClick={() => {
          setOpen((prev) => !prev);
          setError(null);
          setNeedsSignIn(false);
        }}
        className="text-xs font-medium text-stone-500 underline decoration-stone-300 underline-offset-2 hover:text-red-700"
      >
        {open ? "Close report form" : "Report shop"}
      </button>

      {open && (
        <div
          id="store-report-panel"
          className="mt-3 rounded-2xl border border-stone-200 bg-white p-4 text-left shadow-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-stone-900">
              Report {storeName}
            </h3>
            <button
              type="button"
              aria-label="Close report form"
              onClick={() => setOpen(false)}
              className="text-xs text-stone-500 hover:text-stone-800"
            >
              Close
            </button>
          </div>

          <p className="mt-1 text-xs text-stone-500">
            Let our safety team know if this shop or gallery photo shares private home
            details, misleading goods, or unsafe content.
          </p>

          <form onSubmit={handleSubmit} className="mt-3 space-y-3">
            <div>
              <label
                htmlFor="store-report-reason"
                className="block text-xs font-medium text-stone-700"
              >
                Reason for report (5–500 characters)
              </label>
              <textarea
                id="store-report-reason"
                required
                minLength={5}
                maxLength={500}
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Describe what needs moderation review..."
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-orange-600 focus:outline-none"
              />
              <div className="mt-1 text-right text-[11px] text-stone-400">
                {visibleLen}/500
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
              >
                <p>{error}</p>
                {needsSignIn && (
                  <Link
                    href="/sign-in"
                    className="mt-2 inline-block rounded-lg bg-orange-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-800"
                  >
                    Sign In
                  </Link>
                )}
              </div>
            )}

            {notice && (
              <div
                role="status"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
              >
                {notice}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="submit"
                disabled={submitting}
                className="rounded-xl bg-orange-700 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "Submitting..." : "Submit Report"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
