import Link from "next/link";
import { AccountMenu } from "@/components/AccountMenu";
import { RoleSwitcher } from "@/components/RoleSwitcher";
import { Suspense } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { SellerLanguageSwitcher } from "@/components/SellerLanguageSwitcher";

async function SellerIntlShell({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const messages = await getMessages();
  const t = await getTranslations({ locale, namespace: "nav" });

  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <header className="space-y-3 border-b border-stone-200 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link href="/" className="text-sm font-bold text-orange-800 hover:underline">
              {t("backToHome")}
            </Link>
            <span className="text-xs text-stone-500">{t("studioTitle")}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2"><SellerLanguageSwitcher /><AccountMenu /></div>
        </div>
        <RoleSwitcher current="Seller" />
        <nav
          aria-label={t("ariaLabel")}
          className="flex flex-wrap gap-2 text-xs font-semibold"
        >
          <Link
            href="/seller/profile"
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-stone-700 hover:bg-stone-50"
          >
            {t("profile")}
          </Link>
          <Link
            href="/seller/products"
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-stone-700 hover:bg-stone-50"
          >
            {t("products")}
          </Link>
          <Link
            href="/seller/gallery"
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-stone-700 hover:bg-stone-50"
          >
            {t("gallery")}
          </Link>
          <Link
            href="/seller/orders"
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-stone-700 hover:bg-stone-50"
          >
            {t("orders")}
          </Link>
        </nav>
      </header>
      <main>{children}</main>
    </NextIntlClientProvider>
  );
}

export default function SellerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-[#FFFBF7] px-4 py-8 text-stone-900 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <Suspense
          fallback={
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-stone-200 pb-4 text-sm">
                <Link href="/" className="font-bold text-orange-800">
                  ← UdyamSaheli
                </Link>
                <span className="text-xs text-stone-500">Seller Studio</span>
              </div>
              <p className="text-sm text-stone-500">Loading...</p>
            </div>
          }
        >
          <SellerIntlShell>{children}</SellerIntlShell>
        </Suspense>
      </div>
    </div>
  );
}
