import { fulfillmentLabel, readRates } from "@/lib/fulfillment";
import { MarketplaceProducts } from "@/components/cart/MarketplaceProducts";
import Link from "next/link";
import Image from "next/image";
import { Suspense } from "react";
import { connection } from "next/server";
import type { StoreCategory, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getPublicMediaUrl } from "@/lib/storage";
import { AccountMenu, Brand } from "@/components/AccountMenu";
import { RoleSwitcher } from "@/components/RoleSwitcher";

const categories: Record<StoreCategory, string> = {
  FOOD_SPICES: "Food & spices",
  BAKERY_SWEETS: "Bakery & sweets",
  CLOTHING_TEXTILES: "Clothing & textiles",
  HANDMADE_CRAFTS: "Handmade crafts",
  HOME_DECOR: "Home decor",
  BEAUTY_WELLNESS: "Beauty & wellness",
  OTHER: "Other",
};
const navItem = "text-sm font-semibold text-stone-700 hover:text-orange-800";
const pageSize = 24;
type Search = Promise<Record<string, string | string[] | undefined>>;

function directoryLink(q: string, category: string, page = 1) {
  const options = new URLSearchParams();
  if (q) options.set("q", q);
  if (category) options.set("category", category);
  if (page > 1) options.set("page", String(page));
  return (options.size ? "/?" + options.toString() : "/") + "#shops";
}

async function Directory({ query }: { query: Search }) {
  await connection();
  const params = await query;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const category = typeof params.category === "string" && Object.hasOwn(categories, params.category)
    ? params.category as StoreCategory : undefined;
  const page = typeof params.page === "string" && /^[1-9]\d{0,4}$/.test(params.page) ? Number(params.page) : 1;
  const contains = { contains: q, mode: "insensitive" as const };
  const product = { deletedAt: null, OR: [{ title: contains }, { description: contains }] };
  const shopMatches: Prisma.StorefrontWhereInput[] = [
    { name: contains }, { locality: contains }, { pincode: contains }, { description: contains },
    ...(/^[1-9]\d{5}$/.test(q) ? [{ deliveryFees: { array_contains: [{ pincode: q }] } }] : []),
  ];
  const filters: Prisma.StorefrontWhereInput = {
    isActive: true, whatsappVerifiedAt: { not: null }, user: { deletedAt: null },
    category,
    ...(q ? { OR: [...shopMatches, { products: { some: product } }] } : {}),
  };
  const [listings, shops] = await Promise.all([
    prisma.product.findMany({
      where: {
        deletedAt: null,
        storefront: filters,
        ...(q ? { OR: [...product.OR, { storefront: { OR: shopMatches } }] } : {}),
      },
      select: {
        id: true, title: true, pricePaise: true, unit: true,
        imageKey: true, inStock: true, isMadeToOrder: true,
        storefront: { select: {
          id: true, name: true, slug: true, locality: true, pincode: true,
          pickupEnabled: true, deliveryFees: true,
          acceptingOrders: true, paymentPolicy: true, advancePercent: true,
        } },
      },
      orderBy: [{ storefront: { acceptingOrders: "desc" } }, { inStock: "desc" }, { createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize + 1,
    }),
    prisma.storefront.findMany({
      where: filters,
      orderBy: [{ acceptingOrders: "desc" }, { name: "asc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize + 1,
      // This directory is public. Keep exact addresses, login details and payment identifiers private.
      select: {
        name: true, slug: true, locality: true, pincode: true, category: true,
        pickupEnabled: true, deliveryFees: true,
        acceptingOrders: true, coverImageKey: true, description: true,
        products: {
          where: q ? product : { deletedAt: null }, take: 3,
          orderBy: [{ inStock: "desc" }, { createdAt: "desc" }],
          select: { id: true, title: true, imageKey: true, pricePaise: true, inStock: true },
        },
        _count: { select: { products: { where: { deletedAt: null } } } },
      },
    }),
  ]);
  return (
    <>
      <section className="relative isolate overflow-hidden rounded-[1.75rem] bg-[#ffeacf] px-6 pt-7 sm:px-10 sm:py-12 lg:px-14 lg:py-14">
        <div className="relative z-10 max-w-[34rem] sm:w-[58%]">
          <p className="mb-4 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.15em] text-[#95421f] sm:text-xs">
            <span className="h-px w-6 bg-current" /> Women-led local shops
          </p>
          <h1 className="font-serif text-[clamp(2.3rem,5vw,4.45rem)] leading-[1.04] tracking-[-.045em] text-[#143e34]">
            Made at home.<br /><em className="text-[#ad4221]">Found nearby.</em>
          </h1>
          <p className="mt-4 max-w-sm text-[15px] leading-relaxed text-stone-700 sm:text-base">
            Find homemade food, gifts and everyday essentials from local sellers. Compare prices and order from one shop at a time.
          </p>
          <form key={q + category} action="/#shops" role="search" className="mt-6 flex items-center gap-2 rounded-2xl border border-[#e8cfaf] bg-white p-1.5 pl-3.5 shadow-sm">
            {category && <input type="hidden" name="category" value={category} />}
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" className="shrink-0 text-stone-500" stroke="currentColor" strokeWidth="2" fill="none"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
            <input type="search" name="q" aria-label="Search shops, products, locality or pincode" defaultValue={q} maxLength={80}
              className="min-w-0 flex-1 py-2.5 text-sm outline-none placeholder:text-stone-500 focus-visible:ring-2 focus-visible:ring-orange-700"
              placeholder="Shop, product, locality or pincode" />
            <button type="submit" className="rounded-xl bg-[#af401c] px-3 py-3 text-sm font-bold text-white hover:bg-orange-900 sm:px-6">Search</button>
          </form>
        </div>
        <Image src="/market-stall.svg" alt="" width={580} height={350} priority
          className="mx-auto mt-4 w-full max-w-[21rem] sm:absolute sm:right-0 sm:bottom-2 sm:mt-0 sm:w-[44%] sm:max-w-none lg:right-5 lg:w-[47%]" />
      </section>

      <section id="shops" className="scroll-mt-4 pt-9 sm:pt-11">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif text-3xl tracking-tight text-[#173f35] sm:text-4xl">{q ? "Products matching “" + q + "”" : "Shop local products"}</h2>
          {(category || q || page > 1) && <Link href="/#shops" className="text-sm font-semibold text-orange-800 underline">Clear filters</Link>}
        </div>
        <nav aria-label="Shop categories" className="mb-6 flex flex-wrap gap-2">
          {[["", "All shops"], ...Object.entries(categories)].map(([value, label]) => (
            <Link key={value} href={directoryLink(q, value)} prefetch={false}
              aria-current={value === (category ?? "") ? "page" : undefined}
              className="rounded-full border border-stone-200 bg-white px-3.5 py-2 text-[13px] font-medium text-stone-700 hover:border-emerald-800 aria-[current=page]:border-[#17473d] aria-[current=page]:bg-[#17473d] aria-[current=page]:text-white">
              {label}
            </Link>
          ))}
        </nav>
        {listings.length > 0 && (
          <MarketplaceProducts products={listings.slice(0, pageSize).map(item => ({
            ...item, storefront: { ...item.storefront, deliveryFees: readRates(item.storefront.deliveryFees) },
            imageUrl: getPublicMediaUrl(item.imageKey),
          }))} />
        )}
        {shops.length > 0 && <h2 className="mt-9 mb-4 font-serif text-3xl text-teal-950">Explore local shops</h2>}
        {!shops.length && !listings.length ? (
          <div className="rounded-2xl border border-dashed border-orange-200 bg-white p-8 text-center">
            <h3 className="font-bold text-stone-900">No shops found</h3>
            <p className="mt-2 text-sm text-stone-600">{q || category || page > 1 ? "Try another locality, product or category." : "Verified shops will appear here as they open."}</p>
            <Link className="mt-3 inline-block text-sm font-semibold text-orange-800 underline" prefetch={false} href={category || q || page > 1 ? "/#shops" : "/seller"}>
              {category || q || page > 1 ? "Show all shops" : "Set up a shop"}
            </Link>
          </div>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {shops.slice(0, pageSize).map(shop => {
              const cover = getPublicMediaUrl(shop.coverImageKey) || getPublicMediaUrl(shop.products.find(product => product.imageKey)?.imageKey);
              const hasProducts = shop._count.products > 0;
              return (
                <Link href={"/store/" + shop.slug} key={shop.slug}
                  className="group overflow-hidden rounded-2xl border border-stone-200 bg-white transition hover:border-orange-300 hover:shadow-md">
                  <div className="relative flex aspect-[2.35] items-center justify-center overflow-hidden bg-[#f7e0b8]">
                    {cover ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={cover} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <Image src="/shop-cover.svg" alt="" width={540} height={230} className="h-full w-full object-cover" />
                    )}
                    <span className="absolute top-3 left-3 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-stone-800">{categories[shop.category]}</span>
                  </div>
                  <div className="space-y-2 p-5">
                    <h3 className="flex items-center justify-between gap-3 text-xl font-bold capitalize text-[#17473d]">
                      <span className="min-w-0 truncate">{shop.name}</span>
                      <span aria-hidden="true" className="text-orange-800 transition group-hover:translate-x-1">→</span>
                    </h3>
                    <p className="text-sm capitalize text-stone-600">{shop.locality} · {shop.pincode}</p>
                    <p className="text-xs font-semibold text-teal-800">{fulfillmentLabel(shop)}</p>
                    {shop.description && <p className="line-clamp-2 text-sm text-stone-600">{shop.description}</p>}
                    {shop.products.map(item => (
                      <div key={item.id} className="flex items-baseline justify-between gap-4 text-sm">
                        <span className="truncate">{item.title}</span>
                        <span className="shrink-0">{item.inStock ? "₹" + item.pricePaise / 100 : "Sold out"}</span>
                      </div>
                    ))}
                    <div className="mt-4 flex items-center justify-between gap-2 border-t border-stone-100 pt-3 text-xs">
                      <span className={shop.acceptingOrders && hasProducts ? "text-emerald-800" : "text-stone-500"}>
                        {!hasProducts ? "No products listed yet" : shop.acceptingOrders ? "Accepting orders" : "Orders paused"}
                      </span>
                      <span className="font-bold text-orange-800">View shop</span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
        <div className="mt-5 flex justify-between text-sm font-semibold text-orange-800">
          {page > 1 && <Link href={directoryLink(q, category ?? "", page - 1)}>← Previous results</Link>}
          {(shops.length > pageSize || listings.length > pageSize) && <Link className="ml-auto" href={directoryLink(q, category ?? "", page + 1)}>More results →</Link>}
        </div>
      </section>
    </>
  );
}

export default function HomePage({ searchParams }: { searchParams: Search }) {
  return (
    <div className="min-h-screen bg-[#fffcf6] font-sans text-stone-900">
      <header className="border-b border-stone-200 bg-white">
        <nav aria-label="Main navigation" className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-3 px-4 py-4 sm:px-6">
          <Brand />
          <div className="order-last flex w-full flex-wrap items-center justify-center gap-x-5 gap-y-3 text-sm lg:order-none lg:w-auto">
            <Link href="/#shops" className={navItem}>Browse shops</Link>
            <Link href="/orders" className={navItem}>My orders</Link>
            <Suspense fallback={<span className="h-12 w-44 rounded-full bg-stone-100" />}>
              <RoleSwitcher current="Customer" />
            </Suspense>
          </div>
          <AccountMenu home />
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 pt-5 pb-10 sm:px-6 sm:pt-8">
        <Suspense fallback={<p className="py-12 text-stone-700" role="status">Finding local shops…</p>}>
          <Directory query={searchParams} />
        </Suspense>
      </main>
      <footer className="mx-auto flex max-w-6xl flex-wrap justify-between gap-4 border-t border-stone-200 px-5 py-6 text-sm text-stone-600">
        <span>Sell your homemade products on UdyamSaheli.</span>
        <div className="flex gap-5">
          <Link href="/seller" className="font-semibold text-orange-800">Manage a shop</Link>
          <Link href="/terms">Terms</Link><Link href="/privacy">Privacy</Link>
        </div>
      </footer>
    </div>
  );
}
