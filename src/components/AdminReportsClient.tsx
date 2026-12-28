"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { safeParseJson } from "@/lib/client-fetch";
import { getPublicMediaUrl } from "@/lib/storage";

type ReportStatus = "OPEN" | "RESOLVED";
type StatusFilter = "OPEN" | "RESOLVED" | "ALL";

interface ReportWorkPhoto {
  id: string;
  imageKey: string;
  caption: string;
  isHidden: boolean;
  createdAt?: string;
}

interface ReportStorefront {
  id: string;
  slug: string;
  name: string;
  isActive: boolean;
  workPhotos?: ReportWorkPhoto[];
}

interface AdminReportItem {
  id: string;
  reporterId: string;
  targetType: "STOREFRONT" | "USER";
  targetId: string;
  reason: string;
  status: ReportStatus;
  createdAt: string;
  updatedAt?: string;
  reporter?: { id: string; name: string } | null;
  targetStorefront?: ReportStorefront | null;
  targetUser?: { id: string; name: string; deletedAt?: string | null } | null;
}

interface AdminReportsResponse {
  reports?: AdminReportItem[];
  error?: string;
}

interface ModerationPatchResponse {
  report?: { id: string; status: ReportStatus };
  moderatedWorkPhoto?: { id: string; isHidden: boolean; mediaSyncPending?: boolean } | null;
  moderatedStorefront?: { id: string; slug: string; isActive: boolean } | null;
  error?: string;
}

export function AdminReportsClient() {
  const [filter, setFilter] = useState<StatusFilter>("OPEN");
  const [loading, setLoading] = useState(true);
  const [unauth, setUnauth] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [reports, setReports] = useState<AdminReportItem[]>([]);
  const [busyReportId, setBusyReportId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const qs = filter === "ALL" ? "" : `?status=${filter}`;
    fetch(`/api/v1/admin/reports${qs}`)
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401) {
          setUnauth(true);
          return;
        }
        if (res.status === 403) {
          setForbidden(true);
          return;
        }

        const data = await safeParseJson<AdminReportsResponse>(res);
        if (!active) return;

        if (!res.ok) {
          setError(data?.error || "Failed to load reports.");
          return;
        }
        setReports(data?.reports ?? []);
      })
      .catch(() => {
        if (active) {
          setError("Unable to load moderation queue. Please try again.");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [filter]);

  async function handleModeration(
    reportId: string,
    payload: {
      status?: ReportStatus;
      hideWorkPhotoId?: string;
      isHidden?: boolean;
      storefrontActive?: boolean;
    },
    successText: string
  ) {
    setBusyReportId(reportId);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/v1/admin/reports/${reportId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.status === 401) {
        setUnauth(true);
        return;
      }
      if (res.status === 403) {
        setForbidden(true);
        return;
      }

      const data = await safeParseJson<ModerationPatchResponse>(res);
      if (!res.ok || !data?.report) {
        setError(data?.error || "Moderation update failed.");
        return;
      }

      setReports((prev) =>
        prev.map((item) => {
          const updatedStatus =
            item.id === reportId && data.report ? data.report.status : item.status;

          let updatedStorefront = item.targetStorefront ?? null;
          if (updatedStorefront) {
            if (
              data.moderatedStorefront &&
              updatedStorefront.id === data.moderatedStorefront.id
            ) {
              updatedStorefront = {
                ...updatedStorefront,
                isActive: data.moderatedStorefront.isActive,
              };
            }
            if (data.moderatedWorkPhoto && updatedStorefront.workPhotos) {
              updatedStorefront = {
                ...updatedStorefront,
                workPhotos: updatedStorefront.workPhotos.map((photo) =>
                  photo.id === data.moderatedWorkPhoto!.id
                    ? { ...photo, isHidden: data.moderatedWorkPhoto!.isHidden }
                    : photo
                ),
              };
            }
          }

          return {
            ...item,
            status: updatedStatus,
            targetStorefront: updatedStorefront,
          };
        })
      );

      setMessage(data.moderatedWorkPhoto?.mediaSyncPending
        ? "Gallery change saved. Storage sync pending. The old image link may still work until the next successful sweep."
        : successText);
    } catch {
      setError("Moderation update failed. Please try again.");
    } finally {
      setBusyReportId(null);
    }
  }

  if (unauth) {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center">
        <p className="text-sm text-stone-600">
          Please sign in with an admin account to review reports.
        </p>
        <Link
          href="/sign-in"
          className="mt-3 inline-block rounded-xl bg-orange-700 px-5 py-2 text-sm font-semibold text-white"
        >
          Sign In
        </Link>
      </div>
    );
  }

  if (forbidden) {
    return (
      <div className="rounded-2xl border border-red-200 bg-white p-6 text-center">
        <p className="text-sm font-medium text-red-800">
          Access denied. Admin privileges are required.
        </p>
        <Link
          href="/"
          className="mt-3 inline-block rounded-xl border border-stone-300 px-4 py-2 text-sm font-medium text-stone-700"
        >
          Back to Home
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-stone-900">Safety Reports Queue</h1>
          <p className="text-xs text-stone-500">
            Review reported storefronts, hide policy-violating gallery photos, or
            deactivate shops.
          </p>
        </div>

        <div className="flex gap-2">
          {(["OPEN", "RESOLVED", "ALL"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                if (tab !== filter) {
                  setLoading(true);
                  setError(null);
                  setFilter(tab);
                }
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                filter === tab
                  ? "bg-orange-700 text-white"
                  : "border border-stone-300 bg-white text-stone-700 hover:bg-stone-50"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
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

      {loading ? (
        <p className="text-sm text-stone-500">Loading moderation queue...</p>
      ) : reports.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500">
          No reports found for filter: {filter}.
        </div>
      ) : (
        <div className="space-y-4">
          {reports.map((report) => {
            const isBusy = busyReportId === report.id;
            const storefront = report.targetStorefront ?? null;
            const workPhotos = storefront?.workPhotos ?? [];

            return (
              <article
                key={report.id}
                className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-stone-500">
                        Report #{report.id}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          report.status === "OPEN"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-emerald-100 text-emerald-800"
                        }`}
                      >
                        {report.status}
                      </span>
                      <span className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                        {report.targetType}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-stone-900">
                      {report.reason}
                    </p>
                    <p className="text-xs text-stone-500">
                      Reporter: {report.reporter?.name || report.reporterId} • Target ID:{" "}
                      {report.targetId}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      handleModeration(
                        report.id,
                        { status: report.status === "OPEN" ? "RESOLVED" : "OPEN" },
                        report.status === "OPEN"
                          ? "Report marked as resolved."
                          : "Report reopened."
                      )
                    }
                    className="rounded-xl bg-orange-700 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {report.status === "OPEN" ? "Mark Resolved" : "Reopen"}
                  </button>
                </div>

                {storefront && (
                  <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-stone-900">
                          {storefront.name}{" "}
                          <span
                            className={`ml-2 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              storefront.isActive
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-red-100 text-red-800"
                            }`}
                          >
                            {storefront.isActive ? "Active" : "Deactivated"}
                          </span>
                        </p>
                        <Link
                          href={`/store/${storefront.slug}`}
                          className="text-xs font-medium text-orange-700 underline"
                        >
                          /store/{storefront.slug}
                        </Link>
                      </div>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          handleModeration(
                            report.id,
                            { storefrontActive: !storefront.isActive },
                            storefront.isActive
                              ? "Storefront deactivated and cache invalidated."
                              : "Storefront reactivated and cache invalidated."
                          )
                        }
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
                          storefront.isActive
                            ? "border border-red-300 bg-white text-red-700 hover:bg-red-50"
                            : "border border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-50"
                        }`}
                      >
                        {storefront.isActive ? "Deactivate Shop" : "Activate Shop"}
                      </button>
                    </div>

                    {workPhotos.length > 0 && (
                      <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                        {workPhotos.map((photo) => {
                          const photoUrl = getPublicMediaUrl(photo.imageKey);
                          return (
                            <div
                              key={photo.id}
                              className="space-y-2 rounded-xl border border-stone-200 bg-white p-3"
                            >
                              {photoUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={photoUrl}
                                  alt={photo.caption || "Reported work photo"}
                                  className="h-32 w-full rounded-lg object-cover"
                                />
                              ) : (
                                <div className="flex h-32 items-center justify-center rounded-lg bg-stone-100 px-2 text-center text-[11px] text-stone-500">
                                  Preview unavailable offline
                                </div>
                              )}
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                    photo.isHidden
                                      ? "bg-amber-100 text-amber-900"
                                      : "bg-stone-100 text-stone-700"
                                  }`}
                                >
                                  {photo.isHidden ? "Hidden" : "Visible"}
                                </span>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleModeration(
                                      report.id,
                                      {
                                        hideWorkPhotoId: photo.id,
                                        isHidden: !photo.isHidden,
                                      },
                                      photo.isHidden
                                        ? "Work photo unhidden."
                                        : "Work photo hidden from public storefront."
                                    )
                                  }
                                  className="rounded-lg border border-stone-300 px-2.5 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {photo.isHidden ? "Unhide Photo" : "Hide Photo"}
                                </button>
                              </div>
                              {photo.caption && (
                                <p className="text-xs text-stone-600">{photo.caption}</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
