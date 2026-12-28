export const LOCALE_COOKIE_NAME = "udyam_locale";

export const SUPPORTED_LOCALES = ["en", "hi"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

const DEFAULT_LOCALE: SupportedLocale = "en";
const LOCALE_TAG_PATTERN = /^(en|hi)(?:-[a-z0-9]+)*$/;
const RFC_QVALUE_PATTERN = /^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/;

function normalizeLocaleTag(raw: string | null | undefined): SupportedLocale | null {
  if (!raw) {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const match = LOCALE_TAG_PATTERN.exec(normalized);
  return match ? (match[1] as SupportedLocale) : null;
}

interface LanguageCandidate {
  locale: SupportedLocale;
  q: number;
  index: number;
}

export function resolveSellerLocale({
  cookieValue,
  acceptLanguage,
}: {
  cookieValue?: string | null;
  acceptLanguage?: string | null;
}): SupportedLocale {
  const cookieLocale = normalizeLocaleTag(cookieValue);
  if (cookieLocale) {
    return cookieLocale;
  }

  if (!acceptLanguage || !acceptLanguage.trim()) {
    return DEFAULT_LOCALE;
  }

  const candidates: LanguageCandidate[] = [];
  const items = acceptLanguage.split(",");

  for (let index = 0; index < items.length; index += 1) {
    const rawParts = items[index].split(";");
    const rawTag = rawParts[0]?.trim() ?? "";
    if (!rawTag || rawTag === "*") {
      continue;
    }

    const locale = normalizeLocaleTag(rawTag);
    if (!locale) {
      continue;
    }

    let q = 1;
    let validQ = true;

    for (let i = 1; i < rawParts.length; i += 1) {
      const param = rawParts[i].trim();
      if (!param) {
        continue;
      }
      const qMatch = /^q\s*=\s*(.*)$/i.exec(param);
      if (!qMatch) {
        continue;
      }
      const rawQ = qMatch[1].trim();
      if (!RFC_QVALUE_PATTERN.test(rawQ)) {
        validQ = false;
        break;
      }
      q = Number(rawQ);
    }

    if (!validQ || q <= 0) {
      continue;
    }

    candidates.push({ locale, q, index });
  }

  if (candidates.length === 0) {
    return DEFAULT_LOCALE;
  }

  candidates.sort((a, b) => b.q - a.q || a.index - b.index);
  return candidates[0].locale;
}
