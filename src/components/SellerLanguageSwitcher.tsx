"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { LOCALE_COOKIE_NAME, type SupportedLocale } from "@/i18n/locale";

export function SellerLanguageSwitcher() {
  const locale = useLocale();
  const router = useRouter();
  const t = useTranslations("common.language");

  function switchLocale(nextLocale: SupportedLocale) {
    if (locale === nextLocale) {
      return;
    }
    document.cookie = `${LOCALE_COOKIE_NAME}=${nextLocale}; path=/; max-age=31536000; SameSite=Lax`;
    router.refresh();
  }

  return (
    <div
      role="group"
      aria-label={t("label")}
      className="inline-flex items-center rounded-lg border border-stone-300 bg-white p-0.5 text-xs"
    >
      <button
        type="button"
        onClick={() => switchLocale("en")}
        aria-pressed={locale === "en"}
        aria-label={t("switchToEnglish")}
        className={`rounded-md px-2.5 py-1 font-semibold transition ${
          locale === "en"
            ? "bg-orange-700 text-white"
            : "text-stone-700 hover:bg-stone-100"
        }`}
      >
        {t("english")}
      </button>
      <button
        type="button"
        onClick={() => switchLocale("hi")}
        aria-pressed={locale === "hi"}
        aria-label={t("switchToHindi")}
        className={`rounded-md px-2.5 py-1 font-semibold transition ${
          locale === "hi"
            ? "bg-orange-700 text-white"
            : "text-stone-700 hover:bg-stone-100"
        }`}
      >
        {t("hindi")}
      </button>
    </div>
  );
}
