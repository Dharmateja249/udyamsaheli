"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { safeParseJson } from "@/lib/client-fetch";
import { compressImageForUpload } from "@/lib/client-image";
import { getPublicMediaUrl } from "@/lib/storage";

const MAX_WORK_PHOTOS = 20;

interface WorkPhotoItem {
  id: string;
  imageKey: string;
  caption: string;
  isHidden?: boolean;
  createdAt?: string;
}

interface WorkPhotosResponse {
  workPhotos?: WorkPhotoItem[];
  error?: string;
}

interface MeResponse {
  storefront?: {
    id?: string;
    slug?: string;
    isActive?: boolean;
  } | null;
  error?: string;
}

export function SellerGalleryClient() {
  const t = useTranslations("gallery");
  const tCommon = useTranslations("common");

  const [loading, setLoading] = useState(true);
  const [unauth, setUnauth] = useState(false);
  const [deactivated, setDeactivated] = useState(false);
  const [hasStore, setHasStore] = useState(false);
  const [storeSlug, setStoreSlug] = useState<string | null>(null);
  const [photos, setPhotos] = useState<WorkPhotoItem[]>([]);

  const [pendingImageKey, setPendingImageKey] = useState("");
  const [caption, setCaption] = useState("");
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([fetch("/api/v1/work-photos"), fetch("/api/v1/me")])
      .then(async ([workRes, meRes]) => {
        if (!active) return;

        if (workRes.status === 401 || meRes.status === 401) {
          setUnauth(true);
          return;
        }

        const [workData, meData] = await Promise.all([
          safeParseJson<WorkPhotosResponse>(workRes),
          safeParseJson<MeResponse>(meRes),
        ]);
        if (!active) return;

        if (
          workRes.status === 403 ||
          meRes.status === 403 ||
          meData?.storefront?.isActive === false
        ) {
          setDeactivated(true);
          return;
        }

        if (workRes.status === 400 || !meData?.storefront) {
          setHasStore(false);
          return;
        }

        if (!workRes.ok) {
          setHasStore(true);
          setStoreSlug(meData.storefront.slug ?? null);
          setError(workData?.error || t("errors.loadFailed"));
          return;
        }

        setHasStore(true);
        setStoreSlug(meData.storefront.slug ?? null);
        setPhotos(workData?.workPhotos ?? []);
      })
      .catch(() => {
        if (active) {
          setError(t("errors.loadRetry"));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [t]);

  async function handleImageUpload(file: File) {
    if (photos.length >= MAX_WORK_PHOTOS) {
      setError(t("errors.maxPhotosReached", { max: MAX_WORK_PHOTOS }));
      return;
    }

    setUploading(true);
    setError(null);
    setMessage(null);
    try {
      const compressed = await compressImageForUpload(file, "gallery");
      const fd = new FormData();
      fd.append("purpose", "gallery");
      fd.append("file", compressed);

      const res = await fetch("/api/v1/uploads/image", {
        method: "POST",
        body: fd,
      });
      const data = await safeParseJson<{ imageKey?: string; error?: string }>(res);
      if (!res.ok || !data?.imageKey) {
        throw new Error(data?.error || t("errors.uploadFailed"));
      }
      setPendingImageKey(data.imageKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.uploadFailed"));
    } finally {
      setUploading(false);
    }
  }

  async function handleCreatePhoto(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingImageKey) {
      setError(t("errors.photoRequired"));
      return;
    }

    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/v1/work-photos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          imageKey: pendingImageKey,
          caption,
        }),
      });
      const data = await safeParseJson<{ workPhoto?: WorkPhotoItem; error?: string }>(res);
      if (!res.ok || !data?.workPhoto) {
        throw new Error(data?.error || t("errors.addFailed"));
      }

      setPhotos((prev) => [data.workPhoto!, ...prev]);
      setPendingImageKey("");
      setCaption("");
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setMessage(t("messages.added"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.addFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(photoId: string) {
    setDeletingId(photoId);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/v1/work-photos/${photoId}`, {
        method: "DELETE",
      });
      const data = await safeParseJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data?.error || t("errors.removeFailed"));
      }
      setPhotos((prev) => prev.filter((item) => item.id !== photoId));
      setMessage(t("messages.removed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.removeFailed"));
    } finally {
      setDeletingId(null);
    }
  }

  if (loading) {
    return <p className="text-sm text-stone-500">{t("loading")}</p>;
  }

  if (unauth) {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center">
        <p className="text-sm text-stone-600">{t("unauth.message")}</p>
        <Link
          href="/sign-in"
          className="mt-3 inline-block rounded-xl bg-orange-700 px-5 py-2 text-sm font-semibold text-white"
        >
          {tCommon("signIn")}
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

  const pendingPreviewUrl = getPublicMediaUrl(pendingImageKey);
  const atPhotoCap = photos.length >= MAX_WORK_PHOTOS;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-stone-900">{t("header.title")}</h1>
          <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-xs font-semibold text-orange-900">
            {t("header.countBadge", { count: photos.length, max: MAX_WORK_PHOTOS })}
          </span>
        </div>
        {storeSlug && (
          <div className="flex flex-wrap gap-2">
            <Link
              href={`/store/${storeSlug}`}
              className="rounded-lg bg-orange-700 px-3 py-2 text-xs font-semibold text-white"
            >
              {tCommon("viewStorefront")}
            </Link>
          </div>
        )}
      </div>

      {/* English key gallery.privacyReminder.body: "Avoid house numbers, nameplates, or street signs in your photos. Visible photos appear on your public storefront." */}
      <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-950">
        <span className="font-semibold">{t("privacyReminder.title")}</span>{" "}
        {t("privacyReminder.body")}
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

      <form
        onSubmit={handleCreatePhoto}
        className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
      >
        <h2 className="font-semibold text-stone-900">{t("form.heading")}</h2>

        <label className="block space-y-1 text-sm">
          <span className="font-medium text-stone-700">
            {t("form.choosePhotoLabel")}
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={uploading || submitting || atPhotoCap}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImageUpload(file);
            }}
            className="block w-full text-xs text-stone-600"
          />
        </label>

        {uploading && (
          <p className="text-xs font-medium text-orange-700">
            {t("form.uploading")}
          </p>
        )}

        {pendingImageKey && (
          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
            {pendingPreviewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={pendingPreviewUrl}
                alt={t("form.previewAlt")}
                className="h-36 w-full rounded-lg object-cover sm:w-64"
              />
            ) : (
              <p className="text-xs text-stone-600">{t("form.uploadedReady")}</p>
            )}
          </div>
        )}

        <label className="block space-y-1 text-sm">
          <span className="font-medium text-stone-700">
            {t("form.captionLabel")}
          </span>
          <input
            type="text"
            maxLength={200}
            value={caption}
            disabled={submitting || atPhotoCap}
            onChange={(e) => setCaption(e.target.value)}
            placeholder={t("form.captionPlaceholder")}
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="submit"
            disabled={uploading || submitting || !pendingImageKey || atPhotoCap}
            className="rounded-xl bg-orange-700 px-5 py-2 text-sm font-semibold text-white hover:bg-orange-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? t("form.adding") : t("form.submit")}
          </button>
          {atPhotoCap && (
            <span className="text-xs font-medium text-amber-800">
              {t("form.capReachedHint", { max: MAX_WORK_PHOTOS })}
            </span>
          )}
        </div>
      </form>

      {photos.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500">
          {t("empty")}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {photos.map((photo) => {
            const imgUrl = getPublicMediaUrl(photo.imageKey);
            return (
              <article
                key={photo.id}
                className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xs"
              >
                {imgUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={imgUrl}
                    alt={photo.caption || t("card.imageAltFallback")}
                    className="h-44 w-full object-cover"
                  />
                ) : (
                  <div className="flex h-44 items-center justify-center bg-stone-100 text-xs text-stone-500">
                    {t("card.previewUnavailableOffline")}
                  </div>
                )}

                <div className="flex items-start justify-between gap-3 p-4">
                  <div className="space-y-1">
                    {photo.caption ? (
                      <p className="text-sm text-stone-700">{photo.caption}</p>
                    ) : (
                      <p className="text-xs italic text-stone-400">
                        {t("card.noCaption")}
                      </p>
                    )}
                    {photo.isHidden && (
                      <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                        {t("card.hiddenByModeration")}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={deletingId === photo.id}
                    onClick={() => void handleDelete(photo.id)}
                    aria-label={
                      photo.caption
                        ? t("card.removeAriaWithCaption", {
                            caption: photo.caption,
                          })
                        : t("card.removeAriaDefault")
                    }
                    className="shrink-0 rounded-md px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    {deletingId === photo.id
                      ? tCommon("removing")
                      : tCommon("remove")}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
