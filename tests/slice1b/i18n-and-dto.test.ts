import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOCALE_COOKIE_NAME,
  SUPPORTED_LOCALES,
  resolveSellerLocale,
} from "@/i18n/locale";
import { getOpaqueSellerFolder } from "@/lib/media";
import {
  toPublicStorefrontDto,
  type StorefrontRecordForPublicDto,
} from "@/lib/public-storefront";

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function collectFlatMessages(
  node: unknown,
  prefix = ""
): Record<string, string> {
  if (typeof node === "string") {
    return { [prefix]: node };
  }
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    throw new Error(`Invalid translation value at "${prefix}": expected string or plain object`);
  }
  const entries = Object.entries(node as Record<string, unknown>);
  if (entries.length === 0) {
    throw new Error(`Empty translation object at "${prefix}"`);
  }
  const out: Record<string, string> = {};
  for (const [key, val] of entries) {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    Object.assign(out, collectFlatMessages(val, nextPrefix));
  }
  return out;
}

function extractPlaceholders(template: string): string[] {
  const matches = template.matchAll(/\{([a-zA-Z0-9_]+)(?:,[^}]*)?\}/g);
  return Array.from(new Set(Array.from(matches, (m) => m[1]))).sort();
}

function listDirectoriesRecursively(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const fullPath = path.join(dir, entry.name);
      results.push(fullPath, ...listDirectoriesRecursively(fullPath));
    }
  }
  return results;
}

function collectAllKeys(obj: unknown): string[] {
  if (obj === null || typeof obj !== "object") {
    return [];
  }
  if (Array.isArray(obj)) {
    return obj.flatMap((item) => collectAllKeys(item));
  }
  const record = obj as Record<string, unknown>;
  const keys = Object.keys(record);
  for (const val of Object.values(record)) {
    keys.push(...collectAllKeys(val));
  }
  return keys;
}

type FullLeakRecord = StorefrontRecordForPublicDto & {
  userId: string;
  whatsappNumber: string;
  pendingWhatsappNumber: string;
  whatsappCodeHash: string;
  deletedAt: Date | null;
  user: {
    loginPhone: string;
  };
};

function makeFullLeakRecord(
  overrides: Partial<FullLeakRecord> = {}
): FullLeakRecord {
  const folder = getOpaqueSellerFolder("user_1");
  return {
    id: "sf_1",
    userId: "user_1",
    slug: "meera-rasoi",
    name: "Meera's Rasoi",
    category: "FOOD_SPICES",
    locationVisibility: "HOME_BASED",
    locality: "Malviya Nagar",
    landmark: "Behind Central Park",
    pincode: "302017",
    fullAddress: "Flat 402, Shanti Residency, Malviya Nagar",
    acceptingOrders: true,
    acceptsBulkOrders: true,
    bulkOrderNote: "Min 2 days notice for festive hampers",
    paymentPolicy: "ADVANCE_PERCENT",
    advancePercent: 30,
    upiId: "meera@okaxis",
    fssaiNumber: "12345678901234",
    coverImageKey: `sellers/${folder}/cover/11111111-1111-1111-1111-111111111111.jpg`,
    description: "Homemade pickles and papad",
    isActive: true,
    whatsappNumber: "+919876543210",
    pendingWhatsappNumber: "+919999999999",
    whatsappCodeHash: "secret-hash-value",
    deletedAt: null,
    user: {
      loginPhone: "+919876543210",
    },
    products: [
      {
        id: "prod_active",
        title: "Mango Pickle",
        description: "Homemade aam ka achar",
        pricePaise: 25000,
        unit: "500g jar",
        imageKey: `sellers/${folder}/product/22222222-2222-2222-2222-222222222222.jpg`,
        inStock: true,
        isMadeToOrder: false,
        deletedAt: null,
      },
      {
        id: "prod_deleted",
        title: "Old Deleted Pickle",
        description: "Should not appear",
        pricePaise: 15000,
        unit: "250g jar",
        imageKey: null,
        inStock: false,
        isMadeToOrder: false,
        deletedAt: new Date("2026-01-01T00:00:00Z"),
      },
    ],
    workPhotos: [
      {
        id: "wp_visible",
        imageKey: `sellers/${folder}/gallery/33333333-3333-3333-3333-333333333333.webp`,
        caption: "Festive gift packing",
        isHidden: false,
      },
      {
        id: "wp_hidden",
        imageKey: `sellers/${folder}/gallery/44444444-4444-4444-4444-444444444444.webp`,
        caption: "Moderated hidden photo",
        isHidden: true,
      },
    ],
    ...overrides,
  };
}

describe("Milestone M4 — Seller Hindi i18n & DTO Privacy Tests", () => {
  describe("1. messages/en.json & messages/hi.json parity, non-empty & placeholder checks", () => {
    const enRaw = JSON.parse(readWorkspaceFile("messages/en.json")) as Record<string, unknown>;
    const hiRaw = JSON.parse(readWorkspaceFile("messages/hi.json")) as Record<string, unknown>;
    const enFlat = collectFlatMessages(enRaw);
    const hiFlat = collectFlatMessages(hiRaw);

    it("includes all required Seller Studio top-level namespaces in both locales", () => {
      const requiredNamespaces = ["common", "nav", "profile", "products", "gallery"];
      expect(Object.keys(enRaw).sort()).toEqual([...requiredNamespaces].sort());
      expect(Object.keys(hiRaw).sort()).toEqual([...requiredNamespaces].sort());
    });

    it("has identical recursive key sets and non-empty strings in en.json and hi.json", () => {
      const enKeys = Object.keys(enFlat).sort();
      const hiKeys = Object.keys(hiFlat).sort();
      expect(hiKeys).toEqual(enKeys);
      expect(enKeys.length).toBeGreaterThan(50);

      for (const key of enKeys) {
        expect(enFlat[key].trim().length, `Empty en value at ${key}`).toBeGreaterThan(0);
        expect(hiFlat[key].trim().length, `Empty hi value at ${key}`).toBeGreaterThan(0);
      }
    });

    it("has identical ICU placeholder tokens across every key in en.json and hi.json", () => {
      for (const key of Object.keys(enFlat)) {
        const enPlaceholders = extractPlaceholders(enFlat[key]);
        const hiPlaceholders = extractPlaceholders(hiFlat[key]);
        expect(hiPlaceholders, `Placeholder mismatch at ${key}`).toEqual(enPlaceholders);
      }
    });

    it("contains Devanagari script translations across all Seller Studio namespaces in hi.json", () => {
      const devanagariRegex = /[\u0900-\u097F]/;
      for (const namespace of ["common", "nav", "profile", "products", "gallery"]) {
        const serialized = JSON.stringify(hiRaw[namespace]);
        expect(
          devanagariRegex.test(serialized),
          `Namespace "${namespace}" in messages/hi.json must contain Hindi Devanagari copy`
        ).toBe(true);
      }
    });
  });

  describe("2. resolveSellerLocale unit tests (src/i18n/locale.ts)", () => {
    it("exports the expected cookie name and supported locales", () => {
      expect(LOCALE_COOKIE_NAME).toBe("udyam_locale");
      expect(SUPPORTED_LOCALES).toEqual(["en", "hi"]);
    });

    it("prioritizes valid udyam_locale cookie over Accept-Language header", () => {
      expect(
        resolveSellerLocale({
          cookieValue: "hi",
          acceptLanguage: "en-US,en;q=0.9",
        })
      ).toBe("hi");

      expect(
        resolveSellerLocale({
          cookieValue: "en",
          acceptLanguage: "hi-IN,hi;q=0.9",
        })
      ).toBe("en");
    });

    it("normalizes case, whitespace, and strict BCP-47 subtags while rejecting lookalikes", () => {
      expect(resolveSellerLocale({ cookieValue: "HI" })).toBe("hi");
      expect(resolveSellerLocale({ cookieValue: "  hi-IN  " })).toBe("hi");
      expect(resolveSellerLocale({ cookieValue: "hi-Deva" })).toBe("hi");
      expect(resolveSellerLocale({ cookieValue: "EN-us" })).toBe("en");

      // Non-boundary lookalikes must NOT match "hi" or "en"
      expect(
        resolveSellerLocale({ cookieValue: "hinglish", acceptLanguage: "hi-IN" })
      ).toBe("hi");
      expect(
        resolveSellerLocale({ cookieValue: "english", acceptLanguage: "hi" })
      ).toBe("hi");
      expect(
        resolveSellerLocale({ cookieValue: "hindi", acceptLanguage: "en" })
      ).toBe("en");
      expect(
        resolveSellerLocale({ cookieValue: "high", acceptLanguage: "en" })
      ).toBe("en");
      expect(
        resolveSellerLocale({ cookieValue: "hi-", acceptLanguage: "hi-IN" })
      ).toBe("hi");
      expect(
        resolveSellerLocale({ cookieValue: "hi_IN", acceptLanguage: "hi-IN" })
      ).toBe("hi");
    });

    it("falls back from invalid/missing cookies to quality-weighted Accept-Language", () => {
      expect(
        resolveSellerLocale({
          cookieValue: "fr",
          acceptLanguage: "hi-IN,hi;q=0.9",
        })
      ).toBe("hi");

      expect(
        resolveSellerLocale({
          cookieValue: "fr",
          acceptLanguage: "fr-FR,fr;q=0.9",
        })
      ).toBe("en");

      expect(
        resolveSellerLocale({
          acceptLanguage: "en-US,en;q=0.9,hi;q=0.5",
        })
      ).toBe("en");

      expect(
        resolveSellerLocale({
          acceptLanguage: "hi-IN,hi;q=0.9,en;q=0.8",
        })
      ).toBe("hi");

      expect(
        resolveSellerLocale({
          acceptLanguage: "en;q=0.4, hi-IN;q=0.8",
        })
      ).toBe("hi");

      expect(
        resolveSellerLocale({
          acceptLanguage: "fr-FR,fr;q=0.9,hi;q=0.8,en;q=0.7",
        })
      ).toBe("hi");

      expect(
        resolveSellerLocale({
          acceptLanguage: "fr;q=0.9, hi-IN",
        })
      ).toBe("hi");

      // Equal q tie-breaking preserves header order
      expect(
        resolveSellerLocale({
          acceptLanguage: "hi;q=0.8,en;q=0.8",
        })
      ).toBe("hi");
      expect(
        resolveSellerLocale({
          acceptLanguage: "en;q=0.8,hi;q=0.8",
        })
      ).toBe("en");

      // Whitespace and additional extension parameters
      expect(
        resolveSellerLocale({
          acceptLanguage: " hi-IN ; level=1 ; q = 0.9 , en ; q = 0.8 ",
        })
      ).toBe("hi");
    });

    it("rejects q=0 entries, wildcards, malformed q values, and handles empty/null inputs", () => {
      expect(
        resolveSellerLocale({ acceptLanguage: "hi;q=0, en;q=0.5" })
      ).toBe("en");
      expect(
        resolveSellerLocale({ acceptLanguage: "hi;q=0.000" })
      ).toBe("en");
      expect(
        resolveSellerLocale({ acceptLanguage: "en;q=0, hi;q=0.1" })
      ).toBe("hi");
      expect(
        resolveSellerLocale({ acceptLanguage: "*;q=0.9, hi;q=0.5" })
      ).toBe("hi");
      expect(
        resolveSellerLocale({ acceptLanguage: "hi;q=abc, en;q=0.5" })
      ).toBe("en");
      expect(
        resolveSellerLocale({ acceptLanguage: "hi;q=1.5, en;q=0.5" })
      ).toBe("en");
      expect(
        resolveSellerLocale({ acceptLanguage: "hi;q=-0.1, en;q=0.5" })
      ).toBe("en");
      expect(
        resolveSellerLocale({ acceptLanguage: "hi;q=0.1234, en;q=0.5" })
      ).toBe("en");

      expect(resolveSellerLocale({})).toBe("en");
      expect(resolveSellerLocale({ cookieValue: null, acceptLanguage: null })).toBe("en");
      expect(resolveSellerLocale({ cookieValue: "   ", acceptLanguage: "" })).toBe("en");
      expect(resolveSellerLocale({ acceptLanguage: ";;;, ,,," })).toBe("en");
      expect(resolveSellerLocale({ acceptLanguage: ";q=0.9" })).toBe("en");
    });
  });

  describe("3. Unprefixed routing & seller client resilience invariants", () => {
    it("contains zero [locale] directories under src/app/", () => {
      const appDirs = listDirectoriesRecursively(path.join(ROOT, "src/app"));
      const localeDirs = appDirs.filter((dir) => {
        const name = path.basename(dir);
        return name.includes("[locale]") || name.includes("[...locale]");
      });
      expect(localeDirs).toEqual([]);
    });

    it("preserves canonical unprefixed routes and isolates next-intl to seller/layout.tsx", () => {
      for (const requiredRoute of [
        "src/app/store/[slug]/page.tsx",
        "src/app/seller/layout.tsx",
        "src/app/seller/profile/page.tsx",
        "src/app/seller/products/page.tsx",
        "src/app/seller/gallery/page.tsx",
      ]) {
        expect(fs.existsSync(path.join(ROOT, requiredRoute))).toBe(true);
      }

      const nextConfig = stripComments(readWorkspaceFile("next.config.ts"));
      expect(nextConfig).toContain('createNextIntlPlugin("./src/i18n/request.ts")');
      expect(nextConfig).not.toMatch(/\bi18n\s*:/);

      const proxyFile = stripComments(readWorkspaceFile("src/proxy.ts"));
      expect(proxyFile).not.toContain("next-intl");

      const rootLayout = stripComments(readWorkspaceFile("src/app/layout.tsx"));
      expect(rootLayout).not.toContain("next-intl");
      expect(rootLayout).not.toMatch(/\b(cookies|headers|getLocale|getMessages)\s*\(/);

      const sellerLayout = stripComments(readWorkspaceFile("src/app/seller/layout.tsx"));
      expect(sellerLayout).toContain("<Suspense");
      expect(sellerLayout).toContain("<NextIntlClientProvider");
      expect(sellerLayout).toContain("<SellerLanguageSwitcher");
    });

    it("uses safeParseJson instead of raw res.json() in SellerProductsClient.tsx (D3-04)", () => {
      const productsClient = stripComments(
        readWorkspaceFile("src/components/SellerProductsClient.tsx")
      );
      expect(productsClient).toContain("safeParseJson");
      expect(productsClient).not.toMatch(/\.json\s*\(/);
    });
  });

  describe('4. "use cache" RSC purity static check', () => {
    it("keeps public-storefront.ts and store/[slug]/page.tsx completely free of dynamic/i18n APIs", () => {
      const publicStorefront = stripComments(
        [ "public-storefront.ts", "storefront-query.ts", "public-storefront.dev.ts" ]
        .map(file => readWorkspaceFile("src/lib/" + file)).join("\n")
      );
      expect(publicStorefront).toContain('"use cache"');
      expect(publicStorefront).toContain("cacheTag(");
      expect(publicStorefront).toContain("cacheLife(");
      expect(publicStorefront).not.toMatch(
        /\b(auth|cookies|headers|getLocale|getMessages|getTranslations|connection)\s*\(/
      );
      expect(publicStorefront).not.toContain("next/headers");
      expect(publicStorefront).not.toContain("next-intl");

      const storePage = stripComments(readWorkspaceFile("src/app/store/[slug]/page.tsx"));
      expect(storePage).toContain("<Suspense");
      expect(storePage).toContain("<StorefrontContent");
      expect(storePage).not.toMatch(
        /\b(auth|cookies|headers|getLocale|getMessages|getTranslations|connection)\s*\(/
      );
      expect(storePage).not.toContain("next/headers");
      expect(storePage).not.toContain("next-intl");
    });
  });

  describe("5. Recursive forbidden-keys deep scan on toPublicStorefrontDto with workPhotos", () => {
    const FORBIDDEN_ALWAYS = [
      "whatsappNumber",
      "upiId",
      "loginPhone",
      "isHidden",
      "userId",
      "whatsappCodeHash",
      "pendingWhatsappNumber",
      "deletedAt",
      "isActive",
    ];

    it("filters hidden workPhotos, omits HOME_BASED landmark/fullAddress, and leaks zero forbidden keys or values", () => {
      const dto = toPublicStorefrontDto(makeFullLeakRecord(), 3);
      expect(dto).not.toBeNull();
      expect(dto!.ordersCompleted).toBe(3);
      expect(dto!.acceptsUpi).toBe(true);
      expect(dto!.products).toHaveLength(1);
      expect(dto!.products[0].id).toBe("prod_active");
      expect(dto!.workPhotos).toEqual([
        {
          id: "wp_visible",
          imageKey: dto!.workPhotos![0].imageKey,
          caption: "Festive gift packing",
        },
      ]);

      const keys = collectAllKeys(dto);
      for (const forbidden of [...FORBIDDEN_ALWAYS, "fullAddress", "landmark"]) {
        expect(keys).not.toContain(forbidden);
      }

      const serialized = JSON.stringify(dto);
      for (const sensitiveValue of [
        "+919876543210",
        "+919999999999",
        "secret-hash-value",
        "meera@okaxis",
        "Flat 402",
        "Behind Central Park",
        "user_1",
        "Old Deleted Pickle",
        "Moderated hidden photo",
      ]) {
        expect(serialized).not.toContain(sensitiveValue);
      }
    });

    it("exposes fullAddress & landmark for PUBLIC_SHOP while still filtering hidden workPhotos and forbidden keys", () => {
      const dto = toPublicStorefrontDto(
        makeFullLeakRecord({ locationVisibility: "PUBLIC_SHOP" }),
        0
      );
      expect(dto).not.toBeNull();
      expect(dto!.ordersCompleted).toBeNull();
      expect(dto!.fullAddress).toBe("Flat 402, Shanti Residency, Malviya Nagar");
      expect(dto!.landmark).toBe("Behind Central Park");
      expect(dto!.workPhotos).toHaveLength(1);
      expect(dto!.workPhotos![0].id).toBe("wp_visible");

      const keys = collectAllKeys(dto);
      for (const forbidden of FORBIDDEN_ALWAYS) {
        expect(keys).not.toContain(forbidden);
      }
    });

    it("returns null for inactive storefronts and handles undefined or all-hidden workPhotos", () => {
      expect(
        toPublicStorefrontDto(makeFullLeakRecord({ isActive: false }), 5)
      ).toBeNull();

      const withoutPhotos = toPublicStorefrontDto(
        makeFullLeakRecord({ workPhotos: undefined }),
        1
      );
      expect(withoutPhotos).not.toBeNull();
      expect("workPhotos" in withoutPhotos!).toBe(false);

      const allHidden = toPublicStorefrontDto(
        makeFullLeakRecord({
          workPhotos: [
            {
              id: "wp_hidden_only",
              imageKey: "sellers/abc/gallery/55555555-5555-5555-5555-555555555555.webp",
              caption: "Hidden",
              isHidden: true,
            },
          ],
        }),
        1
      );
      expect(allHidden).not.toBeNull();
      expect(allHidden!.workPhotos).toEqual([]);
    });
  });
});
