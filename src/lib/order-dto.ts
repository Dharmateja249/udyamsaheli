import type {
  CancelledBy,
  FulfillmentType,
  LocationVisibility,
  NotificationStatus,
  OrderStatus,
  OrderType,
  PaymentPolicy,
  PaymentStatus,
  Prisma,
  StoreCategory,
} from "@prisma/client";
import { formatOrderNumber } from "@/lib/domain";

export type OrderViewerRole = "CUSTOMER" | "SELLER";

export interface OrderDtoNotificationInput {
  id: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  notifiedAt: Date | string | null;
  nextRetryAt: Date | string | null;
  createdAt: Date | string;
}

export interface OrderDtoInput {
  id: string;
  storefrontId: string;
  customerId: string;
  orderNumber: number;
  orderType: OrderType;
  fulfillmentType: FulfillmentType;
  deliveryPincode?: string | null;
  deliveryFeePaise?: number;
  deliveryAddress?: string | null;
  customerName: string;
  customerPhone: string;
  preferredPickupTime: string | null;
  notes: string;
  paymentPolicySnapshot: PaymentPolicy;
  advancePercentSnapshot: number | null;
  fullAddressSnapshot?: string | null;
  landmarkSnapshot?: string | null;
  whatsappNumberSnapshot?: string | null;
  upiIdSnapshot?: string | null;
  totalPaise: number | null;
  upfrontPaise: number | null;
  remainingPaise: number | null;
  paymentStatus: PaymentStatus;
  status: OrderStatus;
  expiresAt: Date | string;
  acceptedAt: Date | string | null;
  readyAt: Date | string | null;
  completedAt: Date | string | null;
  cancelledAt: Date | string | null;
  cancelledBy: CancelledBy | null;
  cancelReason: string | null;
  refundNote: string | null;
  createdAt: Date | string;
  storefront: {
    id: string;
    userId: string;
    slug: string;
    name: string;
    category: StoreCategory;
    locationVisibility: LocationVisibility;
    locality: string;
    landmark: string;
    fullAddress: string;
    whatsappNumber: string | null;
    upiId: string | null;
  };
  items: Array<{
    id: string;
    productId: string;
    titleSnapshot: string;
    unitPricePaise: number;
    quantity: number;
  }>;
  notifications?: OrderDtoNotificationInput[];
}

export interface OrderStorefrontSummaryDto {
  id: string;
  slug: string;
  name: string;
  category: StoreCategory;
  locationVisibility: LocationVisibility;
  locality: string;
  landmark: string | null;
  fullAddress: string | null;
  whatsappNumber: string | null;
  upiId: string | null;
}

export interface OrderItemDto {
  id: string;
  productId: string;
  titleSnapshot: string;
  unitPricePaise: number;
  quantity: number;
}

export interface OrderNotificationDto {
  id: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  notifiedAt: string | null;
  nextRetryAt: string | null;
  createdAt: string;
}

export interface OrderDtoBase {
  id: string;
  storefrontId: string;
  orderNumber: number;
  formattedOrderNumber: string;
  status: OrderStatus;
  orderType: OrderType;
  fulfillmentType: FulfillmentType;
  deliveryPincode?: string | null;
  deliveryFeePaise?: number;
  deliveryAddress?: string | null;
  paymentPolicySnapshot: PaymentPolicy;
  advancePercentSnapshot: number | null;
  paymentStatus: PaymentStatus;
  totalPaise: number | null;
  upfrontPaise: number | null;
  remainingPaise: number | null;
  preferredPickupTime: string | null;
  notes: string;
  expiresAt: string;
  acceptedAt: string | null;
  readyAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelledBy: CancelledBy | null;
  createdAt: string;
  storefront: OrderStorefrontSummaryDto;
  items: OrderItemDto[];
}

export interface CustomerOrderDto extends OrderDtoBase {
  viewerRole: "CUSTOMER";
  cancelReason: string | null;
  refundNote?: never;
  notifications?: never;
}

export interface SellerOrderDto extends OrderDtoBase {
  viewerRole: "SELLER";
  customerId: string;
  customerName: string;
  customerPhone: string;
  cancelReason: string | null;
  refundNote: string | null;
  notifications?: OrderNotificationDto[];
}

export type OrderDto = CustomerOrderDto | SellerOrderDto;

/**
 * Explicit safe Prisma `select` covering all `OrderDtoInput` fields while omitting
 * sensitive columns (`idempotencyKey`, `payloadHash`, `whatsappCodeHash`, etc.).
 */
export const ORDER_DTO_SELECT = {
  id: true,
  storefrontId: true,
  customerId: true,
  orderNumber: true,
  orderType: true,
  fulfillmentType: true,
  deliveryAddress: true,
  deliveryPincode: true,
  deliveryFeePaise: true,
  customerName: true,
  customerPhone: true,
  preferredPickupTime: true,
  notes: true,
  paymentPolicySnapshot: true,
  advancePercentSnapshot: true,
  fullAddressSnapshot: true,
  landmarkSnapshot: true,
  whatsappNumberSnapshot: true,
  upiIdSnapshot: true,
  totalPaise: true,
  upfrontPaise: true,
  remainingPaise: true,
  paymentStatus: true,
  status: true,
  expiresAt: true,
  acceptedAt: true,
  readyAt: true,
  completedAt: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  refundNote: true,
  createdAt: true,
  storefront: {
    select: {
      id: true,
      userId: true,
      slug: true,
      name: true,
      category: true,
      locationVisibility: true,
      locality: true,
      landmark: true,
      fullAddress: true,
      whatsappNumber: true,
      upiId: true,
    },
  },
  items: {
    select: {
      id: true,
      productId: true,
      titleSnapshot: true,
      unitPricePaise: true,
      quantity: true,
    },
  },
  notifications: {
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      attempts: true,
      lastError: true,
      notifiedAt: true,
      nextRetryAt: true,
      createdAt: true,
    },
  },
} as const satisfies Prisma.OrderSelect;

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function toIsoOrNull(value: Date | string | null): string | null {
  if (value === null) return null;
  return toIso(value);
}

/**
 * Role-aware strict privacy serializer (`D2-09`).
 * - Non-participants and unauthenticated viewers receive `null`.
 * - For customers, `isRevealed` holds only for `ACCEPTED | READY | COMPLETED`.
 *   Transitioning `ACCEPTED -> CANCELLED` immediately re-hides private contact,
 *   UPI ID, and `HOME_BASED` address fields.
 */
export function toOrderDto(
  order: OrderDtoInput,
  viewerUserId: string | null
): OrderDto | null {
  if (!viewerUserId) {
    return null;
  }

  const isSeller = order.storefront.userId === viewerUserId;
  const isCustomer = order.customerId === viewerUserId;
  if (!isSeller && !isCustomer) {
    return null;
  }

  const items: OrderItemDto[] = order.items.map((item) => ({
    id: item.id,
    productId: item.productId,
    titleSnapshot: item.titleSnapshot,
    unitPricePaise: item.unitPricePaise,
    quantity: item.quantity,
  }));

  const baseFields = {
    id: order.id,
    storefrontId: order.storefrontId,
    orderNumber: order.orderNumber,
    formattedOrderNumber: formatOrderNumber(order.orderNumber),
    status: order.status,
    orderType: order.orderType,
    fulfillmentType: order.fulfillmentType,
    ...(order.fulfillmentType === "DELIVERY" ? {
      deliveryPincode: order.deliveryPincode,
      deliveryFeePaise: order.deliveryFeePaise,
      deliveryAddress: !isSeller || ["ACCEPTED", "READY", "COMPLETED"].includes(order.status)
        ? order.deliveryAddress : null,
    } : {}),
    paymentPolicySnapshot: order.paymentPolicySnapshot,
    advancePercentSnapshot: order.advancePercentSnapshot,
    paymentStatus: order.paymentStatus,
    totalPaise: order.totalPaise,
    upfrontPaise: order.upfrontPaise,
    remainingPaise: order.remainingPaise,
    preferredPickupTime: order.preferredPickupTime,
    notes: order.notes,
    expiresAt: toIso(order.expiresAt),
    acceptedAt: toIsoOrNull(order.acceptedAt),
    readyAt: toIsoOrNull(order.readyAt),
    completedAt: toIsoOrNull(order.completedAt),
    cancelledAt: toIsoOrNull(order.cancelledAt),
    cancelledBy: order.cancelledBy,
    createdAt: toIso(order.createdAt),
    items,
  };

  const pickup = order.fullAddressSnapshot === undefined ? order.storefront : {
    landmark: order.landmarkSnapshot ?? "",
    fullAddress: order.fullAddressSnapshot ?? "",
    whatsappNumber: order.whatsappNumberSnapshot ?? null,
    upiId: order.upiIdSnapshot ?? null,
  };

  if (isSeller) {
    const sellerDto: SellerOrderDto = {
      ...baseFields,
      viewerRole: "SELLER",
      storefront: {
        id: order.storefront.id,
        slug: order.storefront.slug,
        name: order.storefront.name,
        category: order.storefront.category,
        locationVisibility: order.storefront.locationVisibility,
        locality: order.storefront.locality,
        landmark: pickup.landmark,
        fullAddress: pickup.fullAddress,
        whatsappNumber: pickup.whatsappNumber,
        upiId: pickup.upiId,
      },
      customerId: order.customerId,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      cancelReason: order.cancelReason,
      refundNote: order.refundNote,
      ...(order.notifications !== undefined
        ? {
            notifications: order.notifications.map((n) => ({
              id: n.id,
              status: n.status,
              attempts: n.attempts,
              lastError: n.lastError,
              notifiedAt: toIsoOrNull(n.notifiedAt),
              nextRetryAt: toIsoOrNull(n.nextRetryAt),
              createdAt: toIso(n.createdAt),
            })),
          }
        : {}),
    };
    return sellerDto;
  }

  const isRevealed =
    order.status === "ACCEPTED" ||
    order.status === "READY" ||
    order.status === "COMPLETED";

  const revealPrivateAddress = order.fulfillmentType === "PICKUP" &&
    (order.storefront.locationVisibility === "PUBLIC_SHOP" || isRevealed);

  const trimmedUpi = pickup.upiId?.trim() || null;
  const revealUpi =
    isRevealed &&
    order.paymentPolicySnapshot !== "FULL_ON_PICKUP" &&
    trimmedUpi !== null;

  const customerDto: CustomerOrderDto = {
    ...baseFields,
    viewerRole: "CUSTOMER",
    storefront: {
      id: order.storefront.id,
      slug: order.storefront.slug,
      name: order.storefront.name,
      category: order.storefront.category,
      locationVisibility: order.storefront.locationVisibility,
      locality: order.storefront.locality,
      landmark: revealPrivateAddress ? (isRevealed ? pickup.landmark : order.storefront.landmark) : null,
      fullAddress: revealPrivateAddress ? (isRevealed ? pickup.fullAddress : order.storefront.fullAddress) : null,
      whatsappNumber: isRevealed ? pickup.whatsappNumber : null,
      upiId: revealUpi ? trimmedUpi : null,
    },
    cancelReason: order.status === "CANCELLED" ? order.cancelReason : null,
  };

  return customerDto;
}
