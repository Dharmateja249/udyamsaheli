import { deliveryRates, type DeliveryRate } from "@/lib/fulfillment";
import { randomBytes } from "node:crypto";
import { sellerVerification } from "@/lib/domain";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthUser } from "@/lib/auth";
import { generateSlug, stripInvisibleUnicode } from "@/lib/domain";
import { toStructuredErrorResponse } from "@/lib/http";
import { validateImageKeyOwnership } from "@/lib/media";

const StoreCategoryEnum = z.enum([
  "FOOD_SPICES",
  "BAKERY_SWEETS",
  "CLOTHING_TEXTILES",
  "HANDMADE_CRAFTS",
  "HOME_DECOR",
  "BEAUTY_WELLNESS",
  "OTHER",
]);

const cleanText = (min: number, max: number) =>
  z
    .string()
    .transform((s) => stripInvisibleUnicode(s).trim())
    .pipe(z.string().min(min).max(max));

const optionalCleanText = (max: number) =>
  z
    .string()
    .transform((s) => stripInvisibleUnicode(s).trim())
    .pipe(z.string().max(max));

const StorefrontPayloadSchema = z
  .object({
    name: cleanText(2, 80),
    category: StoreCategoryEnum,
    locationVisibility: z.enum(["HOME_BASED", "PUBLIC_SHOP"]).default("HOME_BASED"),
    locality: cleanText(2, 120),
    landmark: optionalCleanText(120).optional().default(""),
    pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, "Enter a valid 6-digit Indian pincode"),
    fullAddress: cleanText(5, 300),
    paymentPolicy: z
      .enum(["FULL_ON_PICKUP", "ADVANCE_PERCENT", "FULL_UPFRONT"])
      .default("FULL_ON_PICKUP"),
    advancePercent: z.number().int().min(1).max(99).nullable().optional().default(null),
    upiId: z
      .string()
      .trim()
      .max(80)
      .nullable()
      .optional()
      .default(null),
    fssaiNumber: z
      .string()
      .trim()
      .max(30)
      .nullable()
      .optional()
      .default(null),
    coverImageKey: z.string().trim().max(260).nullable().optional().default(null),
    description: optionalCleanText(600).optional().default(""),
    pickupEnabled: z.boolean().optional(),
    deliveryFees: deliveryRates.optional(),
    acceptingOrders: z.boolean().optional().default(false),
  })
  .strip();

const UPI_REGEX = /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/;
const FSSAI_REGEX = /^\d{14}$/;

export interface SaveStorefrontInput {
  verification?: NonNullable<ReturnType<typeof sellerVerification>>;
  userId: string;
  slug: string;
  name: string;
  category: z.infer<typeof StoreCategoryEnum>;
  locationVisibility: "HOME_BASED" | "PUBLIC_SHOP";
  locality: string;
  landmark: string;
  pincode: string;
  fullAddress: string;
  paymentPolicy: "FULL_ON_PICKUP" | "ADVANCE_PERCENT" | "FULL_UPFRONT";
  advancePercent: number | null;
  upiId: string | null;
  fssaiNumber: string | null;
  coverImageKey: string | null;
  description: string;
  pickupEnabled?: boolean;
  deliveryFees?: DeliveryRate[];
  acceptingOrders: boolean;
}

function isSlugUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: string; meta?: { target?: unknown } };
  if (e.code !== "P2002") return false;
  if (!e.meta?.target) return true;
  return Array.isArray(e.meta.target)
    ? e.meta.target.includes("slug")
    : String(e.meta.target).includes("slug");
}

export function createStorefrontMeHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string; sellerWhatsappNumber?: string | null; sellerVerifiedAt?: Date | null }>;
  getStorefrontByUserId: (userId: string) => Promise<{
    id: string;
    slug: string;
    isActive?: boolean;
    whatsappVerifiedAt: Date | null;
    coverImageKey?: string | null;
  } | null>;
  findAvailableSlug?: (baseSlug: string) => Promise<string>;
  storageObjectExists?: (key: string) => Promise<boolean>;
  isImageKeyReferenced?: (key: string, excludeStorefrontId?: string) => Promise<boolean>;
  removeFromStorage?: (key: string) => Promise<void>;
  saveStorefront: (input: SaveStorefrontInput) => Promise<{ id: string; slug: string }>;
  revalidateStore: (slug: string) => void;
}) {
  return async function PUT(request: Request) {
    try {
      const authUser = await deps.getAuthUser();
      if (!authUser) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      }

      let rawJson: unknown;
      try {
        rawJson = await request.json();
      } catch {
        return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
      }

      const parsed = StorefrontPayloadSchema.safeParse(rawJson);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message || "Invalid storefront data" },
          { status: 400 }
        );
      }

      const data = parsed.data;
      if ((data.pickupEnabled !== undefined || data.deliveryFees !== undefined) &&
          (data.pickupEnabled === undefined || !data.deliveryFees ||
           (!data.pickupEnabled && !data.deliveryFees.length))) {
        return NextResponse.json({ error: "Offer pickup or add at least one delivery PIN code and fee." }, { status: 400 });
      }
      const cleanUpi = data.upiId && data.upiId.trim().length > 0 ? data.upiId.trim() : null;
      if (cleanUpi && !UPI_REGEX.test(cleanUpi)) {
        return NextResponse.json(
          { error: "Enter a valid UPI ID (e.g. name@upi)" },
          { status: 400 }
        );
      }

      const cleanFssai =
        data.fssaiNumber && data.fssaiNumber.trim().length > 0
          ? data.fssaiNumber.trim()
          : null;
      if (cleanFssai && !FSSAI_REGEX.test(cleanFssai)) {
        return NextResponse.json(
          { error: "FSSAI registration number must be 14 digits" },
          { status: 400 }
        );
      }

      if (
        (data.paymentPolicy === "ADVANCE_PERCENT" || data.paymentPolicy === "FULL_UPFRONT") &&
        !cleanUpi
      ) {
        return NextResponse.json(
          { error: "UPI ID is required when selecting advance or full upfront payment" },
          { status: 400 }
        );
      }

      if (data.paymentPolicy === "ADVANCE_PERCENT" && data.advancePercent === null) {
        return NextResponse.json(
          { error: "Advance percentage (1–99%) is required" },
          { status: 400 }
        );
      }

      const normalizedAdvance =
        data.paymentPolicy === "ADVANCE_PERCENT" ? data.advancePercent : null;

      const user = await deps.upsertUser(authUser);
      const existing = await deps.getStorefrontByUserId(user.id);

      if (existing && existing.isActive === false) {
        return NextResponse.json(
          { error: "Storefront has been deactivated" },
          { status: 403 }
        );
      }

      const verification = existing ? null : sellerVerification(user);
      if (!existing?.whatsappVerifiedAt && !verification) {
        return NextResponse.json({ error: "Verify your WhatsApp number before saving your shop." }, { status: 400 });
      }
      if (data.acceptingOrders && !existing) {
        // Opening for orders is a separate action after creation.
        return NextResponse.json(
          { error: "Save your shop before enabling orders." },
          { status: 400 }
        );
      }

      if (data.coverImageKey) {
        try {
          validateImageKeyOwnership(data.coverImageKey, user.id, "cover");
        } catch (err) {
          return NextResponse.json(
            { error: err instanceof Error ? err.message : "Invalid cover image key" },
            { status: 400 }
          );
        }
        if (deps.storageObjectExists && !(await deps.storageObjectExists(data.coverImageKey))) {
          return NextResponse.json(
            { error: "Uploaded cover image was not found in storage" },
            { status: 400 }
          );
        }
      }

      const baseSlug = generateSlug(data.name);
      let candidateSlug = existing
        ? existing.slug
        : deps.findAvailableSlug
          ? await deps.findAvailableSlug(baseSlug)
          : baseSlug;

      let saved: { id: string; slug: string } | null = null;
      const maxAttempts = existing ? 1 : 5;

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          saved = await deps.saveStorefront({
            verification: verification ?? undefined,
            userId: user.id,
            slug: candidateSlug,
            name: data.name,
            category: data.category,
            locationVisibility: data.locationVisibility,
            locality: data.locality,
            landmark: data.landmark,
            pincode: data.pincode,
            fullAddress: data.fullAddress,
            paymentPolicy: data.paymentPolicy,
            advancePercent: normalizedAdvance,
            upiId: cleanUpi,
            fssaiNumber: cleanFssai,
            coverImageKey: data.coverImageKey,
            description: data.description,
            pickupEnabled: data.pickupEnabled,
            deliveryFees: data.deliveryFees,
            acceptingOrders: data.acceptingOrders,
          });
          break;
        } catch (err) {
          if (!existing && isSlugUniqueViolation(err) && attempt + 1 < maxAttempts) {
            candidateSlug = `${baseSlug}-${randomBytes(2).toString("hex")}`;
            continue;
          }
          if (!existing && err instanceof Error && "code" in err) {
            if (err.code === "P2002") {
              return NextResponse.json({ error: "This WhatsApp number is already registered." }, { status: 409 });
            }
            if (err.code === "P2025") {
              return NextResponse.json({ error: "Verification changed. Reload your profile." }, { status: 409 });
            }
          }
          throw err;
        }
      }

      if (!saved) {
        return NextResponse.json(
          { error: "Could not allocate a unique shop slug, please retry" },
          { status: 409 }
        );
      }

      if (
        existing?.coverImageKey &&
        existing.coverImageKey !== data.coverImageKey &&
        deps.removeFromStorage
      ) {
        const stillReferenced = deps.isImageKeyReferenced
          ? await deps.isImageKeyReferenced(existing.coverImageKey, existing.id)
          : false;
        if (!stillReferenced) {
          await deps.removeFromStorage(existing.coverImageKey).catch(() => undefined);
        }
      }

      deps.revalidateStore(saved.slug);
      return NextResponse.json(
        { storefront: saved },
        { status: existing ? 200 : 201 }
      );
    } catch (err) {
      return toStructuredErrorResponse(err);
    }
  };
}
