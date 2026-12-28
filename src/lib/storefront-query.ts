import { readRates, type DeliveryRate } from "@/lib/fulfillment";
import type { LocationVisibility, PaymentPolicy, StoreCategory } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export interface PublicProductDto {
  id: string;
  title: string;
  description: string;
  pricePaise: number;
  unit: string;
  imageKey: string | null;
  inStock: boolean;
  isMadeToOrder: boolean;
}

export interface PublicWorkPhotoDto {
  id: string;
  imageKey: string;
  caption: string;
}

export interface PublicStorefrontDto {
  id: string;
  slug: string;
  name: string;
  category: StoreCategory;
  locationVisibility: LocationVisibility;
  locality: string;
  pincode: string;
  landmark?: string;
  fullAddress?: string;
  pickupEnabled?: boolean;
  deliveryFees?: DeliveryRate[];
  acceptingOrders: boolean;
  acceptsBulkOrders: boolean;
  bulkOrderNote: string | null;
  paymentPolicy: PaymentPolicy;
  advancePercent: number | null;
  acceptsUpi: boolean;
  fssaiNumber: string | null;
  coverImageKey: string | null;
  description: string;
  ordersCompleted: number | null;
  products: PublicProductDto[];
  workPhotos?: PublicWorkPhotoDto[];
}

export interface StorefrontRecordForPublicDto {
  pickupEnabled?: boolean;
  deliveryFees?: unknown;
  id: string;
  slug: string;
  name: string;
  category: StoreCategory;
  locationVisibility: LocationVisibility;
  locality: string;
  landmark: string;
  pincode: string;
  fullAddress: string;
  acceptingOrders: boolean;
  acceptsBulkOrders: boolean;
  bulkOrderNote: string | null;
  paymentPolicy: PaymentPolicy;
  advancePercent: number | null;
  upiId: string | null;
  fssaiNumber: string | null;
  coverImageKey: string | null;
  description: string;
  isActive: boolean;
  products: Array<{
    id: string;
    title: string;
    description: string;
    pricePaise: number;
    unit: string;
    imageKey: string | null;
    inStock: boolean;
    isMadeToOrder: boolean;
    deletedAt: Date | null;
  }>;
  workPhotos?: Array<{
    id: string;
    imageKey: string;
    caption: string;
    isHidden: boolean;
  }>;
}

/**
 * Explicit whitelist projection for public `/store/[slug]` responses.
 * Never exposes `whatsappNumber`, `upiId`, `loginPhone`, `userId`, or (when `HOME_BASED`)
 * `landmark` / `fullAddress`.
 */
export function toPublicStorefrontDto(
  record: StorefrontRecordForPublicDto,
  distinctCompletedCustomers: number
): PublicStorefrontDto | null {
  if (!record.isActive) return null;

  const base: PublicStorefrontDto = {
    id: record.id,
    slug: record.slug,
    name: record.name,
    category: record.category,
    locationVisibility: record.locationVisibility,
    locality: record.locality,
    pincode: record.pincode,
    pickupEnabled: record.pickupEnabled ?? true,
    deliveryFees: readRates(record.deliveryFees),
    acceptingOrders: record.acceptingOrders,
    acceptsBulkOrders: record.acceptsBulkOrders,
    bulkOrderNote: record.bulkOrderNote,
    paymentPolicy: record.paymentPolicy,
    advancePercent: record.advancePercent,
    acceptsUpi: Boolean(record.upiId && record.upiId.trim().length > 0),
    fssaiNumber: record.fssaiNumber,
    coverImageKey: record.coverImageKey,
    description: record.description,
    ordersCompleted: distinctCompletedCustomers >= 1 ? distinctCompletedCustomers : null,
    products: record.products
      .filter((p) => p.deletedAt === null)
      .map((p) => ({
        id: p.id,
        title: p.title,
        description: p.description,
        pricePaise: p.pricePaise,
        unit: p.unit,
        imageKey: p.imageKey,
        inStock: p.inStock,
        isMadeToOrder: p.isMadeToOrder,
      })),
  };

  if (record.pickupEnabled !== false && record.locationVisibility === "PUBLIC_SHOP") {
    base.landmark = record.landmark;
    base.fullAddress = record.fullAddress;
  }

  if (record.workPhotos !== undefined) {
    base.workPhotos = record.workPhotos
      .filter((w) => !w.isHidden)
      .map((w) => ({
        id: w.id,
        imageKey: w.imageKey,
        caption: w.caption,
      }));
  }

  return base;
}


export async function loadStorefront(slug: string): Promise<PublicStorefrontDto | null> {
  const storefront = await prisma.storefront.findUnique({
    where: { slug },
    select: {
      id: true,
      userId: true,
      slug: true,
      name: true,
      category: true,
      locationVisibility: true,
      locality: true,
      landmark: true,
      pincode: true,
      fullAddress: true,
      pickupEnabled: true,
      deliveryFees: true,
      acceptingOrders: true,
      acceptsBulkOrders: true,
      bulkOrderNote: true,
      paymentPolicy: true,
      advancePercent: true,
      upiId: true,
      fssaiNumber: true,
      coverImageKey: true,
      description: true,
      isActive: true,
      whatsappVerifiedAt: true,
      products: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          title: true,
          description: true,
          pricePaise: true,
          unit: true,
          imageKey: true,
          inStock: true,
          isMadeToOrder: true,
          deletedAt: true,
        },
      },
      workPhotos: {
        where: { isHidden: false },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          imageKey: true,
          caption: true,
          isHidden: true,
        },
      },
    },
  });

  if (!storefront || !storefront.isActive || !storefront.whatsappVerifiedAt) return null;

  const rows = await prisma.$queryRaw<Array<{ cnt: number }>>`
    SELECT COUNT(DISTINCT "customerId")::int AS cnt
    FROM "orders"
    WHERE "storefrontId" = ${storefront.id}
      AND "status" = 'COMPLETED'
      AND "customerId" <> ${storefront.userId}
  `;
  const distinctCompletedCount = rows[0]?.cnt ?? 0;

  return toPublicStorefrontDto(storefront, distinctCompletedCount);
}
