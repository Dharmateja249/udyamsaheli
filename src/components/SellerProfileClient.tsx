"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { safeParseJson } from "@/lib/client-fetch";
import { compressImageForUpload } from "@/lib/client-image";

interface StorefrontState {
  id?: string;
  slug?: string;
  name: string;
  category: string;
  locationVisibility: "HOME_BASED" | "PUBLIC_SHOP";
  locality: string;
  landmark: string;
  pincode: string;
  fullAddress: string;
  paymentPolicy: "FULL_ON_PICKUP" | "ADVANCE_PERCENT" | "FULL_UPFRONT";
  advancePercent: string;
  upiId: string;
  fssaiNumber: string;
  coverImageKey: string;
  description: string;
  pickupEnabled: boolean;
  deliveryFees: { pincode: string; rupees: string }[];
  acceptingOrders: boolean;
  whatsappNumber?: string | null;
  whatsappVerifiedAt?: string | null;
}

const EMPTY_FORM: StorefrontState = {
  name: "",
  category: "FOOD_SPICES",
  locationVisibility: "HOME_BASED",
  locality: "",
  landmark: "",
  pincode: "",
  fullAddress: "",
  paymentPolicy: "FULL_ON_PICKUP",
  advancePercent: "30",
  upiId: "",
  fssaiNumber: "",
  coverImageKey: "",
  description: "",
  pickupEnabled: true,
  deliveryFees: [],
  acceptingOrders: false,
};

export function SellerProfileClient({ inboundTrial = false }: { inboundTrial?: boolean }) {
  const t = useTranslations("profile");
  const tCommon = useTranslations("common");

  const [loading, setLoading] = useState(true);
  const [unauth, setUnauth] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [form, setForm] = useState<StorefrontState>(EMPTY_FORM);
  const [waPhoneInput, setWaPhoneInput] = useState("");
  const [waCodeInput, setWaCodeInput] = useState("");
  const [trial, setTrial] = useState<{ sender: string; challenge: string; text: string } | null>(null);
  const [waBusy, setWaBusy] = useState(false);
  const [waStepSent, setWaStepSent] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/me")
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401) {
          setUnauth(true);
          return;
        }
        const data = await safeParseJson<{
          sellerVerification?: { whatsappNumber: string; whatsappVerifiedAt: string } | null;
          user?: { loginPhone?: string | null };
          storefront?: Partial<Omit<StorefrontState, "advancePercent" | "deliveryFees">> & {
            deliveryFees?: { pincode: string; feePaise: number }[];
            id?: string;
            advancePercent?: number | null;
          };
        }>(res);
        if (!active) return;
        if (!res.ok || !data?.user) throw new Error("Profile unavailable");
        if (data.user?.loginPhone) {
          const phone = data.user.loginPhone;
          setWaPhoneInput((prev) => prev || phone);
        }
        if (!data.storefront && data.sellerVerification) {
          setForm({ ...EMPTY_FORM, ...data.sellerVerification });
          setWaPhoneInput(data.sellerVerification.whatsappNumber);
        }
        if (data.storefront) {
          const s = data.storefront;
          setForm({
            id: s.id,
            slug: s.slug,
            name: s.name || "",
            category: s.category || "OTHER",
            locationVisibility: s.locationVisibility || "HOME_BASED",
            locality: s.locality || "",
            landmark: s.landmark || "",
            pincode: s.pincode || "",
            fullAddress: s.fullAddress || "",
            paymentPolicy: s.paymentPolicy || "FULL_ON_PICKUP",
            advancePercent: s.advancePercent ? String(s.advancePercent) : "30",
            upiId: s.upiId || "",
            fssaiNumber: s.fssaiNumber || "",
            coverImageKey: s.coverImageKey || "",
            description: s.description || "",
            pickupEnabled: s.pickupEnabled ?? true,
            deliveryFees: (s.deliveryFees ?? []).map(row => ({
              pincode: row.pincode, rupees: String(row.feePaise / 100),
            })),
            acceptingOrders: Boolean(s.acceptingOrders),
            whatsappNumber: s.whatsappNumber,
            whatsappVerifiedAt: s.whatsappVerifiedAt,
          });
          if (s.whatsappNumber) {
            setWaPhoneInput(s.whatsappNumber);
          }
        }
      })
      .catch(() => {
        if (active) setError(t("errors.loadProfile"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  async function handleCoverUpload(file: File) {
    setUploadingCover(true);
    setMessage(null);
    setError(null);
    try {
      const compressed = await compressImageForUpload(file, "cover");
      const fd = new FormData();
      fd.append("purpose", "cover");
      fd.append("file", compressed);

      const res = await fetch("/api/v1/uploads/image", {
        method: "POST",
        body: fd,
      });
      const data = await safeParseJson<{ imageKey?: string; error?: string }>(res);
      if (!res.ok || !data?.imageKey) {
        throw new Error(data?.error || tCommon("uploadFailed"));
      }
      setForm((prev) => ({ ...prev, coverImageKey: data.imageKey! }));
      setMessage(t("messages.coverUploaded"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.coverUploadFailed"));
    } finally {
      setUploadingCover(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      if (!form.pickupEnabled && !form.deliveryFees.length) {
        setError("Enable pickup or add a delivery PIN code.");
        return;
      }
      if (form.deliveryFees.some(row => !/^[1-9]\d{5}$/.test(row.pincode) || !/^\d+(?:\.\d{1,2})?$/.test(row.rupees))) {
        setError("Enter a six-digit PIN and a fee in rupees for each area. Use 0 for free delivery.");
        return;
      }
      const payload = {
        name: form.name,
        category: form.category,
        locationVisibility: form.locationVisibility,
        locality: form.locality,
        landmark: form.landmark,
        pincode: form.pincode,
        fullAddress: form.fullAddress,
        paymentPolicy: form.paymentPolicy,
        advancePercent:
          form.paymentPolicy === "ADVANCE_PERCENT"
            ? Number(form.advancePercent)
            : null,
        upiId: form.upiId || null,
        fssaiNumber: form.fssaiNumber || null,
        coverImageKey: form.coverImageKey || null,
        description: form.description,
        pickupEnabled: form.pickupEnabled,
        deliveryFees: form.deliveryFees.map(row => ({
          pincode: row.pincode, feePaise: Math.round(Number(row.rupees) * 100),
        })),
        acceptingOrders: form.acceptingOrders,
      };

      const res = await fetch("/api/v1/storefronts/me", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await safeParseJson<{
        storefront?: { id: string; slug: string };
        error?: string;
      }>(res);
      if (!res.ok || !data?.storefront) {
        throw new Error(data?.error || t("errors.saveFailed"));
      }

      setForm((prev) => ({
        ...prev,
        id: data.storefront!.id,
        slug: data.storefront!.slug,
      }));
      setMessage(t("messages.saved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.saveUnexpected"));
    } finally {
      setSaving(false);
    }
  }

  async function runVerification(action: () => Promise<void>) {
    setWaBusy(true);
    try {
      await action();
    } catch {
      setError(t("errors.whatsappSendFailed"));
    } finally {
      setWaBusy(false);
    }
  }

  async function handleSendWhatsAppCode() {
    setError(null);
    setMessage(null);
    const res = await fetch("/api/v1/storefronts/me/whatsapp/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ whatsappNumber: waPhoneInput }),
    });
    const data = await safeParseJson<{
      trial?: { sender: string; challenge: string; text: string };
      pendingWhatsappNumber?: string;
      error?: string;
    }>(res);
    if (!res.ok) {
      setError(res.status === 503 && data?.error?.includes("21654") ? t("errors.templateRequired") : data?.error || t("errors.whatsappSendFailed"));
      return;
    }
    setTrial(data?.trial ?? null);
    setWaStepSent(true);
    setWaPhoneInput(data?.pendingWhatsappNumber ?? waPhoneInput);
    setWaCodeInput("");
    if (data?.trial) return;
    setMessage(
      t("messages.whatsappCodeSent", {
        phone: data?.pendingWhatsappNumber ?? waPhoneInput,
      })
    );
  }

  async function handleVerifyWhatsAppCode() {
    setError(null);
    setMessage(null);
    const res = await fetch("/api/v1/storefronts/me/whatsapp/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: trial?.challenge ?? waCodeInput }),
    });
    const data = await safeParseJson<{
      waiting?: boolean;
      storefront?: { whatsappNumber?: string; whatsappVerifiedAt?: string };
      error?: string;
    }>(res);
    if (!res.ok) {
      setError(data?.waiting ? t("whatsapp.waitForMessage") : data?.error || t("errors.whatsappVerifyFailed"));
      return;
    }
    setTrial(null);
    setWaStepSent(false);
    setWaPhoneInput(data?.storefront?.whatsappNumber ?? waPhoneInput);
    setWaCodeInput("");
    setForm((prev) => ({
      ...prev,
      whatsappNumber: data?.storefront?.whatsappNumber ?? prev.whatsappNumber,
      whatsappVerifiedAt:
        data?.storefront?.whatsappVerifiedAt ?? new Date().toISOString(),
    }));
    setMessage(t("messages.whatsappVerified"));
  }

  if (loading) {
    return <p className="text-sm text-stone-500">{t("loading")}</p>;
  }

  if (unauth) {
    return (
      <div className="rounded-2xl border border-orange-200 bg-white p-6 text-center">
        <h2 className="text-lg font-bold text-stone-900">{t("unauth.title")}</h2>
        <p className="mt-1 text-sm text-stone-600">{t("unauth.description")}</p>
        <Link
          href="/sign-in"
          className="mt-4 inline-block rounded-xl bg-orange-700 px-5 py-2.5 text-sm font-semibold text-white"
        >
          {tCommon("signIn")}
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-stone-900">
            {!form.whatsappVerifiedAt ? t("whatsapp.heading") : form.id ? t("header.titleEdit") : t("header.titleCreate")}
          </h1>
          <p className="text-sm text-stone-600">{form.whatsappVerifiedAt ? t("header.subtitle") : t("whatsapp.intro")}</p>
        </div>
        {form.slug && form.whatsappVerifiedAt && (
          <div className="flex gap-2">
            <Link
              href={`/store/${form.slug}`}
              className="rounded-lg border border-orange-200 bg-orange-50 px-3.5 py-2 text-xs font-semibold text-orange-800"
            >
              {t("header.viewPublicStore")}
            </Link>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {message && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      )}

      {(!form.whatsappVerifiedAt || !!form.id) && (
        <section className="space-y-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-stone-900">
              {t("whatsapp.heading")}
            </h2>
            {form.whatsappVerifiedAt ? (
              <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">
                {t("whatsapp.verifiedBadge", { phone: form.whatsappNumber ?? "" })}
              </span>
            ) : (
              <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">
                {t("whatsapp.unverifiedBadge")}
              </span>
            )}
          </div>
          <p className="text-xs leading-relaxed text-stone-600">
            {inboundTrial ? t("whatsapp.trialIntro") : t("whatsapp.step2Text")}
          </p>

          <div className="flex flex-wrap gap-2">
            <input
              disabled={waBusy} type="tel" autoComplete="tel" aria-label={t("whatsapp.phonePlaceholder")}
              value={waPhoneInput}
              onChange={(e) => { setWaPhoneInput(e.target.value); setTrial(null); setWaStepSent(false); setWaCodeInput(""); }}
              placeholder={t("whatsapp.phonePlaceholder")}
              className="rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={waBusy || !waPhoneInput.trim()}
              onClick={() => runVerification(handleSendWhatsAppCode)}
              className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              {inboundTrial ? t("whatsapp.continue") : t("whatsapp.sendCode")}
            </button>
          </div>

          {trial && (
            <div className="space-y-3 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-950">
              <p>{t("whatsapp.trialInstructions", { phone: waPhoneInput, sender: trial.sender })}</p>
              <p className="select-all break-words rounded-lg bg-white p-3 font-mono text-sm">{trial.text}</p>
              <div className="flex flex-wrap gap-3">
                <a className="rounded-lg bg-emerald-700 px-4 py-3 font-semibold text-white"
                  href={`https://wa.me/${trial.sender.slice(1)}?text=${encodeURIComponent(trial.text)}`}
                  target="_blank" rel="noopener noreferrer">
                  {t("whatsapp.openChat")}
                </a>
                <button type="button" className="rounded-lg border border-emerald-800 px-4 py-3 font-semibold"
                  disabled={waBusy} onClick={() => runVerification(handleVerifyWhatsAppCode)}>
                  {waBusy ? t("whatsapp.checking") : t("whatsapp.checkMessage")}
                </button>
              </div>
            </div>
          )}

          {waStepSent && !trial && (
            <div className="flex flex-wrap gap-2 pt-1">
              <input
                inputMode="numeric" autoComplete="one-time-code" aria-label={t("whatsapp.codePlaceholder")}
                value={waCodeInput}
                onChange={(e) => setWaCodeInput(e.target.value)}
                placeholder={t("whatsapp.codePlaceholder")}
                maxLength={6}
                className="rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
              <button
                type="button"
                disabled={waBusy || !/^\d{6}$/.test(waCodeInput)}
                onClick={() => runVerification(handleVerifyWhatsAppCode)}
                className="rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white"
              >
                {t("whatsapp.verifyButton")}
              </button>
            </div>
          )}
        </section>
      )}

      {form.whatsappVerifiedAt && (
      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs sm:p-6"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.shopNameLabel")}
            </span>
            <input
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={t("fields.shopNamePlaceholder")}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.categoryLabel")}
            </span>
            <select
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            >
              <option value="FOOD_SPICES">{t("categories.FOOD_SPICES")}</option>
              <option value="BAKERY_SWEETS">{t("categories.BAKERY_SWEETS")}</option>
              <option value="CLOTHING_TEXTILES">
                {t("categories.CLOTHING_TEXTILES")}
              </option>
              <option value="HANDMADE_CRAFTS">
                {t("categories.HANDMADE_CRAFTS")}
              </option>
              <option value="HOME_DECOR">{t("categories.HOME_DECOR")}</option>
              <option value="BEAUTY_WELLNESS">
                {t("categories.BEAUTY_WELLNESS")}
              </option>
              <option value="OTHER">{t("categories.OTHER")}</option>
            </select>
          </label>
        </div>

        <label className="block space-y-1 text-sm">
          <span className="font-medium text-stone-700">
            {t("fields.descriptionLabel")}
          </span>
          <textarea
            rows={3}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder={t("fields.descriptionPlaceholder")}
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
        </label>

        <div className="space-y-2 rounded-xl bg-amber-50/70 p-4">
          <span className="block text-sm font-semibold text-stone-800">
            {t("locationVisibility.heading")}
          </span>
          <div className="flex flex-col gap-2 sm:flex-row">
            <label className="flex flex-1 cursor-pointer items-start gap-2 rounded-lg border border-stone-200 bg-white p-3 text-xs">
              <input
                type="radio"
                name="locationVisibility"
                checked={form.locationVisibility === "HOME_BASED"}
                onChange={() =>
                  setForm({ ...form, locationVisibility: "HOME_BASED" })
                }
              />
              <span>
                <strong>{t("locationVisibility.homeBasedTitle")}</strong>{" "}
                {t("locationVisibility.homeBasedDescription")}
              </span>
            </label>
            <label className="flex flex-1 cursor-pointer items-start gap-2 rounded-lg border border-stone-200 bg-white p-3 text-xs">
              <input
                type="radio"
                name="locationVisibility"
                checked={form.locationVisibility === "PUBLIC_SHOP"}
                onChange={() =>
                  setForm({ ...form, locationVisibility: "PUBLIC_SHOP" })
                }
              />
              <span>
                <strong>{t("locationVisibility.publicShopTitle")}</strong>{" "}
                {t("locationVisibility.publicShopDescription")}
              </span>
            </label>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.localityLabel")}
            </span>
            <input
              required
              value={form.locality}
              onChange={(e) => setForm({ ...form, locality: e.target.value })}
              placeholder={t("fields.localityPlaceholder")}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.landmarkLabel")}
            </span>
            <input
              value={form.landmark}
              onChange={(e) => setForm({ ...form, landmark: e.target.value })}
              placeholder={t("fields.landmarkPlaceholder")}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.pincodeLabel")}
            </span>
            <input
              required
              value={form.pincode}
              onChange={(e) => setForm({ ...form, pincode: e.target.value })}
              placeholder={t("fields.pincodePlaceholder")}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
          </label>
        </div>

        <label className="block space-y-1 text-sm">
          <span className="font-medium text-stone-700">
            {t("fields.fullAddressLabel")}
          </span>
          <input
            required
            value={form.fullAddress}
            onChange={(e) => setForm({ ...form, fullAddress: e.target.value })}
            placeholder={t("fields.fullAddressPlaceholder")}
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.paymentPolicyLabel")}
            </span>
            <select
              value={form.paymentPolicy}
              onChange={(e) =>
                setForm({
                  ...form,
                  paymentPolicy: e.target.value as StorefrontState["paymentPolicy"],
                })
              }
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            >
              <option value="FULL_ON_PICKUP">
                {t("paymentPolicies.FULL_ON_PICKUP")}
              </option>
              <option value="ADVANCE_PERCENT">
                {t("paymentPolicies.ADVANCE_PERCENT")}
              </option>
              <option value="FULL_UPFRONT">
                {t("paymentPolicies.FULL_UPFRONT")}
              </option>
            </select>
          </label>

          {form.paymentPolicy === "ADVANCE_PERCENT" && (
            <label className="block space-y-1 text-sm">
              <span className="font-medium text-stone-700">
                {t("fields.advancePercentLabel")}
              </span>
              <input
                type="number"
                min={1}
                max={99}
                value={form.advancePercent}
                onChange={(e) =>
                  setForm({ ...form, advancePercent: e.target.value })
                }
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </label>
          )}

          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.upiIdLabel")}
            </span>
            <input
              value={form.upiId}
              onChange={(e) => setForm({ ...form, upiId: e.target.value })}
              placeholder={t("fields.upiIdPlaceholder")}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.fssaiLabel")}
            </span>
            <input
              value={form.fssaiNumber}
              onChange={(e) => setForm({ ...form, fssaiNumber: e.target.value })}
              placeholder={t("fields.fssaiPlaceholder")}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block space-y-1 text-sm">
            <span className="font-medium text-stone-700">
              {t("fields.coverPhotoLabel")}
            </span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleCoverUpload(file);
                e.target.value = "";
              }}
              disabled={uploadingCover}
              className="peer sr-only"
            />
            <span className="mt-2 flex w-fit cursor-pointer items-center gap-2 rounded-xl bg-orange-700 px-4 py-3 font-semibold text-white hover:bg-orange-800 peer-focus-visible:ring-2 peer-focus-visible:ring-orange-500 peer-focus-visible:ring-offset-2">
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5" />
              </svg>
              {form.coverImageKey ? t("fields.replaceCover") : t("fields.uploadCover")}
            </span>
            <span className="block text-xs text-stone-500">JPEG, PNG, WebP</span>
            {uploadingCover && (
              <span className="text-xs text-orange-700">
                {t("fields.uploadingCover")}
              </span>
            )}
          </label>
        </div>

        <fieldset className="space-y-3 rounded-2xl border border-stone-200 p-4">
          <legend className="px-1 font-semibold">How customers receive orders</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.pickupEnabled}
              onChange={e => setForm({ ...form, pickupEnabled: e.target.checked })} />
            Customers can pick up from my shop
          </label>
          <p className="text-sm">I arrange delivery to these PIN codes. Enter ₹0 for free delivery. Remove all areas for pickup only.</p>
          {form.deliveryFees.map((row, index) => (
            <div key={index} className="flex flex-wrap items-end gap-2">
              <label className="min-w-24 flex-1 text-sm">PIN code
                <input required inputMode="numeric" maxLength={6} pattern="[1-9][0-9]{5}" value={row.pincode}
                  className="block w-full rounded-lg border p-2"
                  onChange={e => setForm({ ...form, deliveryFees: form.deliveryFees.map((v,i) =>
                    i === index ? { ...v, pincode: e.target.value } : v) })} />
              </label>
              <label className="min-w-24 flex-1 text-sm">Fee (₹)
                <input required inputMode="decimal" value={row.rupees}
                  className="block w-full rounded-lg border p-2"
                  onChange={e => setForm({ ...form, deliveryFees: form.deliveryFees.map((v,i) =>
                    i === index ? { ...v, rupees: e.target.value } : v) })} />
              </label>
              <button type="button" className="p-2 text-sm text-red-700" onClick={() =>
                setForm({ ...form, deliveryFees: form.deliveryFees.filter((_, i) => i !== index) })}>Remove</button>
            </div>
          ))}
          <button type="button" className="rounded-lg border px-3 py-2 text-sm font-bold text-teal-900"
            onClick={() => setForm({ ...form, deliveryFees: [...form.deliveryFees, { pincode: "", rupees: "" }] })}>
            + Add delivery PIN code
          </button>
        </fieldset>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            disabled={!form.id}
            checked={form.acceptingOrders}
            onChange={(e) =>
              setForm({ ...form, acceptingOrders: e.target.checked })
            }
          />
          <span className={!form.whatsappVerifiedAt ? "text-stone-400" : "text-stone-800"}>
            {t("fields.acceptingOrdersLabel")}{" "}
            {!form.id && t("fields.saveFirst")}
          </span>
        </label>

        <button
          type="submit"
          disabled={saving || uploadingCover}
          className="rounded-xl bg-orange-700 px-6 py-2.5 text-sm font-semibold text-white hover:bg-orange-800 disabled:opacity-50"
        >
          {saving
            ? t("actions.saving")
            : form.id
              ? t("actions.update")
              : t("actions.create")}
        </button>
      </form>
      )}


    </div>
  );
}
