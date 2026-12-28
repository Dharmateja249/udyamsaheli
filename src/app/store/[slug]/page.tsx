import type { Metadata } from "next";
import { fulfillmentLabel } from "@/lib/fulfillment";
import Link from "next/link";
import { AccountMenu } from "@/components/AccountMenu";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { formatPaiseToUpiRupees } from "@/lib/domain";
import { getCachedPublicStorefront } from "@/lib/public-storefront";
import { getPublicMediaUrl } from "@/lib/storage";
import { StoreShareTools } from "@/components/StoreShareTools";
import { StoreReportButton } from "@/components/StoreReportButton";
import { CartProvider } from "@/components/cart/CartProvider";
import { AddToCartButton } from "@/components/cart/AddToCartButton";
import { StoreCartDrawerWithSession } from "@/components/cart/CheckoutSession";

const CATEGORY_LABELS: Record<string, string> = {
  FOOD_SPICES: "Food & Spices",
  BAKERY_SWEETS: "Bakery & Sweets",
  CLOTHING_TEXTILES: "Clothing & Textiles",
  HANDMADE_CRAFTS: "Handmade & Crafts",
  HOME_DECOR: "Home Decor",
  BEAUTY_WELLNESS: "Beauty & Wellness",
  OTHER: "Local Business",
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const store = await getCachedPublicStorefront(slug);
  if (!store) {
    return { title: "Shop Not Found — UdyamSaheli" };
  }

  const ogImageUrl = getPublicMediaUrl(store.coverImageKey) ?? new URL("/store-preview.jpg", process.env.PUBLIC_BASE_URL || "http://localhost:33825").href;
  const description =
    store.description ||
    `${store.name} in ${store.locality} (${store.pincode}) on UdyamSaheli.`;

  return {
    title: `${store.name} — UdyamSaheli`,
    description,
    openGraph: {
      title: store.name,
      description,
      type: "website",
      ...(ogImageUrl
        ? {
            images: [
              {
                url: ogImageUrl,
                width: 1200,
                height: 630,
                alt: store.name,
              },
            ],
          }
        : {}),
    },
  };
}

async function StorefrontContent({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const store = await getCachedPublicStorefront(slug);
  if (!store) {
    notFound();
  }

  const coverUrl = getPublicMediaUrl(store.coverImageKey);
  const workPhotos = store.workPhotos ?? [];
  const isFoodSeller =
    store.category === "FOOD_SPICES" || store.category === "BAKERY_SWEETS";

  return (
    <CartProvider
      store={{
        id: store.id,
        slug: store.slug,
        name: store.name,
        acceptingOrders: store.acceptingOrders,
        pickupEnabled: store.pickupEnabled,
        deliveryFees: store.deliveryFees,
        paymentPolicy: store.paymentPolicy,
        advancePercent: store.advancePercent,
        products: store.products,
      }}
    >
      <div className="mx-auto max-w-3xl px-4 py-5 pb-24 sm:px-6">
        <nav className="mb-5 flex items-center justify-between gap-3 text-sm">
          <Link href="/#shops" className="font-semibold text-orange-800 hover:underline">← All shops</Link>
          <div className="flex items-center gap-3">
            <Link href="/orders" className="font-semibold text-stone-700 hover:underline">My orders</Link>
            <AccountMenu />
          </div>
        </nav>
      <div className="overflow-hidden rounded-2xl border border-orange-100 bg-white shadow-xs">
        {coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={coverUrl}
            alt={store.name}
            className="h-48 w-full object-cover sm:h-60"
          />
        ) : (
          <div className="flex h-32 items-center justify-center bg-gradient-to-r from-orange-100 to-amber-50 text-sm font-medium text-orange-800">
            {CATEGORY_LABELS[store.category] ?? store.category}
          </div>
        )}

        <div className="space-y-4 p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span className="inline-block rounded-full bg-orange-100 px-2.5 py-0.5 text-xs font-medium text-orange-800">
                {CATEGORY_LABELS[store.category] ?? store.category}
              </span>
              <h1 className="mt-2 text-2xl font-bold text-stone-900">
                {store.name}
              </h1>
              <p className="mt-1 text-sm text-stone-600">
                {store.locality} — {store.pincode}
              </p>
              <p className="mt-2 text-sm font-bold text-teal-800">{fulfillmentLabel(store)}</p>
              {store.deliveryFees && store.deliveryFees.length > 0 && (
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer font-semibold text-teal-800">Delivery PIN codes and fees</summary>
                  {store.deliveryFees.map(row => <p key={row.pincode}>{row.pincode} · ₹{row.feePaise / 100}</p>)}
                </details>
              )}
              {store.pickupEnabled !== false && (store.locationVisibility === "PUBLIC_SHOP" && store.fullAddress ? (
                <p className="mt-1 text-sm text-stone-700">
                  Pickup Address: {store.fullAddress}
                  {store.landmark ? ` (Near ${store.landmark})` : ""}
                </p>
              ) : (
                <p className="mt-1 text-xs text-stone-500">
                  Home-based seller • Exact pickup address is shared once your
                  order is accepted.
                </p>
              ))}
            </div>

            <div className="flex flex-col items-end gap-1.5 text-xs">
              {store.ordersCompleted !== null && (
                <span className="rounded-full bg-emerald-100 px-3 py-1 font-semibold text-emerald-800">
                  {store.ordersCompleted} Orders Completed
                </span>
              )}
              {!store.acceptingOrders && (
                <span className="rounded-full bg-stone-200 px-3 py-1 font-semibold text-stone-700">
                  Currently Paused
                </span>
              )}
            </div>
          </div>

          {store.description && (
            <p className="text-sm leading-relaxed text-stone-700">
              {store.description}
            </p>
          )}

          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-md bg-stone-100 px-2.5 py-1 font-medium text-stone-700">
              {store.paymentPolicy === "FULL_ON_PICKUP"
                ? (store.pickupEnabled === false ? "Pay on delivery" : store.deliveryFees?.length ? "Pay on pickup or delivery" : "Pay on Pickup")
                : store.paymentPolicy === "FULL_UPFRONT"
                  ? "100% Upfront (UPI)"
                  : `${store.advancePercent}% Advance Upfront (UPI) + Rest on handover`}
            </span>
            {store.acceptsBulkOrders && (
              <span className="rounded-md bg-amber-100 px-2.5 py-1 font-medium text-amber-900">
                Bulk Orders Accepted
              </span>
            )}
          </div>

          {isFoodSeller && (
            <div className="rounded-xl bg-amber-50/80 p-3 text-xs text-stone-600">
              {store.fssaiNumber ? (
                <span>FSSAI Reg: {store.fssaiNumber} • </span>
              ) : null}
              Homemade food prepared by an independent local seller. Please
              confirm allergens before ordering.
            </div>
          )}

          <StoreShareTools storeName={store.name} slug={store.slug} />
        </div>
      </div>

      <section className="mt-8 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-stone-900">Products</h2>
          <span className="text-xs text-stone-500">
            {store.products.length} item{store.products.length === 1 ? "" : "s"}
          </span>
        </div>

        {store.products.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500">
            No products listed yet. Check back soon!
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {store.products.map((product) => {
              const productImgUrl = getPublicMediaUrl(product.imageKey);
              const isOrderable = product.inStock || product.isMadeToOrder;
              return (
                <article
                  id={"product-" + product.id}
                  key={product.id}
                  className="flex flex-col justify-between overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xs"
                >
                  <div>
                    {productImgUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={productImgUrl}
                        alt={product.title}
                        className="h-44 w-full object-cover"
                      />
                    )}
                    <div className="space-y-1.5 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-semibold text-stone-900">
                          {product.title}
                        </h3>
                        <span className="shrink-0 font-bold text-orange-800">
                          ₹{formatPaiseToUpiRupees(product.pricePaise)}
                        </span>
                      </div>
                      <p className="text-xs text-stone-500">Per {product.unit}</p>
                      {product.description && (
                        <p className="text-sm text-stone-600">
                          {product.description}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-stone-100 px-4 py-3 text-xs">
                    <span
                      className={`font-medium ${
                        isOrderable ? "text-emerald-700" : "text-stone-400"
                      }`}
                    >
                      {product.inStock
                        ? "In Stock"
                        : product.isMadeToOrder
                          ? "Made to Order"
                          : "Out of Stock"}
                    </span>
                    <AddToCartButton product={product} />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {workPhotos.length > 0 && (
        <section aria-labelledby="work-gallery-heading" className="mt-8 space-y-4">
          <div className="flex items-center justify-between">
            <h2 id="work-gallery-heading" className="text-lg font-bold text-stone-900">
              Work Gallery
            </h2>
            <span className="text-xs text-stone-500">
              {workPhotos.length} photo{workPhotos.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3">
            {workPhotos.map((photo) => {
              const photoUrl = getPublicMediaUrl(photo.imageKey);
              return (
                <figure
                  key={photo.id}
                  className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xs"
                >
                  {photoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={photoUrl}
                      alt={photo.caption || `${store.name} work photo`}
                      loading="lazy"
                      className="h-44 w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-44 items-center justify-center bg-stone-100 text-xs text-stone-500">
                      Work photo
                    </div>
                  )}
                  {photo.caption && (
                    <figcaption className="p-3 text-xs leading-relaxed text-stone-700">
                      {photo.caption}
                    </figcaption>
                  )}
                </figure>
              );
            })}
          </div>
        </section>
      )}

      <footer className="mt-10 border-t border-stone-200 pt-5 text-xs text-stone-500">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            UdyamSaheli is an intermediary and does not hold or refund payments.
            Independent sellers are responsible for product quality, allergens, and
            FSSAI compliance where applicable.
          </span>
          <div className="flex gap-4">
            <Link href="/terms" className="hover:text-stone-800">
              Terms
            </Link>
            <Link href="/privacy" className="hover:text-stone-800">
              Privacy
            </Link>
          </div>
        </div>
        <StoreReportButton storefrontId={store.id} storeName={store.name} />
      </footer>
      </div>
      <StoreCartDrawerWithSession />
    </CartProvider>
  );
}

export default function PublicStorePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  return (
    <main className="min-h-screen bg-[#FFFBF7] text-stone-900">
      <Suspense
        fallback={
          <div className="mx-auto max-w-3xl px-4 py-12 text-sm text-stone-500">
            Loading storefront...
          </div>
        }
      >
        <StorefrontContent params={params} />
      </Suspense>
    </main>
  );
}
