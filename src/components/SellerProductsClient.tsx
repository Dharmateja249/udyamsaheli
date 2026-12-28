"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { safeParseJson } from "@/lib/client-fetch";
import { compressImageForUpload } from "@/lib/client-image";
import { formatPaiseToUpiRupees } from "@/lib/shared-domain";

interface ProductItem {
  id: string;
  title: string;
  description: string;
  pricePaise: number;
  unit: string;
  imageKey: string | null;
  inStock: boolean;
  isMadeToOrder: boolean;
}

interface MeProductsResponse {
  storefront?: {
    slug?: string | null;
    products?: ProductItem[];
  } | null;
  error?: string;
}

export function SellerProductsClient() {
  const t = useTranslations("products");
  const tCommon = useTranslations("common");

  const [loading, setLoading] = useState(true);
  const [unauth, setUnauth] = useState(false);
  const [hasStore, setHasStore] = useState(false);
  const [storeSlug, setStoreSlug] = useState<string | null>(null);
  const [products, setProducts] = useState<ProductItem[]>([]);

  const [title, setTitle] = useState("");
  const [priceRupees, setPriceRupees] = useState("");
  const [unit, setUnit] = useState("piece");
  const [description, setDescription] = useState("");
  const [imageKey, setImageKey] = useState("");
  const [inStock, setInStock] = useState(true);
  const [isMadeToOrder, setIsMadeToOrder] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadProducts() {
    try {
      const res = await fetch("/api/v1/me");
      if (res.status === 401) {
        setUnauth(true);
        return;
      }
      const data = await safeParseJson<MeProductsResponse>(res);
      if (!res.ok || !data) {
        if (data?.error) setError(data.error);
        return;
      }
      if (data.storefront) {
        setHasStore(true);
        setStoreSlug(data.storefront.slug ?? null);
        setProducts(data.storefront.products || []);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    fetch("/api/v1/me")
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401) {
          setUnauth(true);
          return;
        }
        const data = await safeParseJson<MeProductsResponse>(res);
        if (!active) return;
        if (!res.ok || !data) {
          if (data?.error) setError(data.error);
          return;
        }
        if (data.storefront) {
          setHasStore(true);
          setStoreSlug(data.storefront.slug ?? null);
          setProducts(data.storefront.products || []);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleImageUpload(file: File) {
    setUploading(true);
    setError(null);
    try {
      const compressed = await compressImageForUpload(file, "product");
      const fd = new FormData();
      fd.append("purpose", "product");
      fd.append("file", compressed);

      const res = await fetch("/api/v1/uploads/image", {
        method: "POST",
        body: fd,
      });
      const data = await safeParseJson<{ imageKey?: string; error?: string }>(res);
      if (!res.ok || !data?.imageKey) {
        throw new Error(data?.error || tCommon("uploadFailed"));
      }
      setImageKey(data.imageKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.uploadFailed"));
    } finally {
      setUploading(false);
    }
  }

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsedRupees = Number(priceRupees);
    if (!Number.isFinite(parsedRupees) || parsedRupees < 1) {
      setError(t("errors.invalidPrice"));
      return;
    }

    const res = await fetch("/api/v1/products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title,
        description,
        pricePaise: Math.round(parsedRupees * 100),
        unit,
        imageKey: imageKey || null,
        inStock,
        isMadeToOrder,
      }),
    });
    const data = await safeParseJson<{ error?: string }>(res);
    if (!res.ok) {
      setError(data?.error || t("errors.addFailed"));
      return;
    }
    setTitle("");
    setPriceRupees("");
    setDescription("");
    setImageKey("");
    await loadProducts();
  }

  async function handleDelete(id: string) {
    const res = await fetch(`/api/v1/products/${id}`, { method: "DELETE" });
    if (res.ok) {
      await loadProducts();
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-stone-900">{t("header.title")}</h1>
        {storeSlug && (
          <div className="flex gap-2">
            <Link
              href={`/store/${storeSlug}`}
              className="rounded-lg bg-orange-700 px-3 py-2 text-xs font-semibold text-white"
            >
              {tCommon("viewStorefront")}
            </Link>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      <form
        onSubmit={handleCreateProduct}
        className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
      >
        <h2 className="font-semibold text-stone-900">{t("form.heading")}</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("form.titlePlaceholder")}
            className="rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <input
            required
            type="number"
            min="1"
            step="0.5"
            value={priceRupees}
            onChange={(e) => setPriceRupees(e.target.value)}
            placeholder={t("form.pricePlaceholder")}
            className="rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <input
            required
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            placeholder={t("form.unitPlaceholder")}
            className="rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
        </div>

        <textarea
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("form.descriptionPlaceholder")}
          className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
        />

        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={inStock}
              onChange={(e) => setInStock(e.target.checked)}
            />
            {t("form.inStock")}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={isMadeToOrder}
              onChange={(e) => setIsMadeToOrder(e.target.checked)}
            />
            {t("form.madeToOrder")}
          </label>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImageUpload(file);
            }}
            className="text-xs text-stone-600"
          />
          {uploading && (
            <span className="text-xs text-orange-700">{t("form.uploading")}</span>
          )}
        </div>

        <button
          type="submit"
          className="rounded-xl bg-orange-700 px-5 py-2 text-sm font-semibold text-white hover:bg-orange-800"
        >
          {t("form.submit")}
        </button>
      </form>

      <div className="grid gap-3 sm:grid-cols-2">
        {products.map((p) => (
          <div
            key={p.id}
            className="flex items-start justify-between rounded-xl border border-stone-200 bg-white p-4"
          >
            <div>
              <h3 className="font-semibold text-stone-900">{p.title}</h3>
              <p className="text-sm font-medium text-orange-800">
                {t("card.pricePerUnit", {
                  price: formatPaiseToUpiRupees(p.pricePaise),
                  unit: p.unit,
                })}
              </p>
              <p className="text-xs text-stone-500">
                {p.inStock
                  ? t("card.inStock")
                  : p.isMadeToOrder
                    ? t("card.madeToOrder")
                    : t("card.outOfStock")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDelete(p.id)}
              className="rounded-md px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
            >
              {tCommon("remove")}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
