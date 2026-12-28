import { pinCode, readRates } from "@/lib/fulfillment";
import { createHmac } from "node:crypto";
import { z } from "zod";
import type {
  CancelledBy,
  NotificationStatus,
  OrderStatus,
  PaymentPolicy,
  PaymentStatus,
} from "@prisma/client";
import type { AuthUser } from "@/lib/auth";
import { getAuthUserFromClerk, upsertUserFromAuth } from "@/lib/auth";
import {
  NOTIFICATION_CONFIG,
  ORDER_CAPS,
  calculateOrderSplit,
  computePayloadHash,
  normalizeIndianPhone,
  normalizePickupPhone,
  stripInvisibleUnicode,
  verifyConstantTimeSecret,
  type OrderActor,
} from "@/lib/domain";
import {
  ORDER_DTO_SELECT,
  toOrderDto,
  type CustomerOrderDto,
  type OrderDto,
  type OrderDtoInput,
  type SellerOrderDto,
} from "@/lib/order-dto";
import { prisma } from "@/lib/prisma";
import { consumeAtomicRateLimit } from "@/lib/rate-limit";
import {
  PERMANENT_TWILIO_ERROR_CODES,
  TwilioDeliveryError,
  buildSellerOrderAlertMessage,
  sendOrderWhatsAppMessage,
  type SellerOrderAlertItem,
} from "@/lib/whatsapp";

export const STALE_NOTIFICATION_CLAIM_MS = 2 * 60_000;
export const SWEEP_NOTIFICATION_BATCH_LIMIT = 20;
export const PENDING_EXPIRY_CANCEL_REASON =
  "Order expired after 24 hours without seller response";
export const BLOCKED_AUTO_CANCEL_REASON =
  "Seller is currently not accepting orders";

export class OrderServiceError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "OrderServiceError";
    this.status = status;
    this.code = code;
  }
}

function isPrismaUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

function defaultNow(): Date {
  return new Date();
}

function uniqueNonEmpty(values: Array<string | null | undefined>): string[] {
  const result = new Set<string>();
  for (const val of values) {
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed.length > 0) result.add(trimmed);
    }
  }
  return [...result];
}

// ============================================================================
// Zod v4 Validation Schemas
// ============================================================================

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

export const CheckoutOrderSchema = z
  .object({
    storefrontId: cleanText(1, 120),
    items: z
      .array(
        z
          .object({
            productId: cleanText(1, 120),
            quantity: z.number().int().min(1).max(ORDER_CAPS.MAX_ITEM_QUANTITY),
          })
          .strip()
      )
      .min(1)
      .max(ORDER_CAPS.MAX_LINE_ITEMS_PER_ORDER)
      .refine(
        (items) => new Set(items.map((item) => item.productId)).size === items.length,
        { message: "Duplicate productId entries are not allowed in an order" }
      ),
    idempotencyKey: cleanText(1, 128),
    customerPhone: z.string().max(32).optional(),
    fulfillmentType: z.enum(["PICKUP", "DELIVERY"]).default("PICKUP"),
    deliveryAddress: cleanText(5, 300).optional(),
    deliveryPincode: pinCode.optional(),
    expectedDeliveryFeePaise: z.number().int().nonnegative().optional(),
    preferredPickupTime: optionalCleanText(120)
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
    notes: optionalCleanText(500).optional().default(""),
    expectedTotalPaise: z
      .number()
      .int()
      .min(0)
      .max(ORDER_CAPS.MAX_ORDER_TOTAL_PAISE)
      .optional(),
    expectedAdvancePercent: z.number().int().min(1).max(99).nullable().optional(),
    expectedPaymentPolicy: z
      .enum(["FULL_ON_PICKUP", "ADVANCE_PERCENT", "FULL_UPFRONT"])
      .optional(),
  })
  .strip();

export type CheckoutOrderInput = z.infer<typeof CheckoutOrderSchema>;

export const CancelOrderSchema = z
  .object({
    cancelReason: optionalCleanText(300)
      .nullable()
      .optional()
      .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null)),
    refundNote: optionalCleanText(300)
      .nullable()
      .optional()
      .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null)),
  })
  .strip();

export const MarkOrderPaidSchema = z
  .object({
    paymentStatus: z.enum(["UNPAID", "ADVANCE_PAID", "PAID"]).optional(),
    refundNote: optionalCleanText(300)
      .nullable()
      .optional()
      .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null)),
  })
  .strip()
  .refine((d) => d.paymentStatus !== undefined || d.refundNote !== undefined, {
    message: "Provide paymentStatus or refundNote",
  });

export const BlockCustomerSchema = z
  .object({
    customerId: cleanText(1, 120).optional(),
    orderId: cleanText(1, 120).optional(),
    customerPhone: cleanText(1, 30).optional(),
    reason: optionalCleanText(300).optional().default(""),
  })
  .strip()
  .refine(
    (d) => Boolean(d.customerId || d.orderId || d.customerPhone),
    { message: "Provide customerId, orderId, or customerPhone" }
  );

export const ListOrdersQuerySchema = z
  .object({
    role: z.enum(["customer", "seller"]).optional().default("customer"),
    status: z
      .enum(["PENDING", "QUOTED", "ACCEPTED", "READY", "COMPLETED", "CANCELLED"])
      .optional(),
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
    cursor: cleanText(1, 120).optional(),
  })
  .strip();

// ============================================================================
// Pure Domain / Notification / Webhook / Sweep Helpers
// ============================================================================

export function validateCheckoutPreconditions(input: {
  isActive: boolean;
  acceptingOrders: boolean;
  whatsappVerifiedAt: Date | string | null;
  isBlocked: boolean;
}): void {
  if (
    !input.isActive ||
    !input.acceptingOrders ||
    !input.whatsappVerifiedAt ||
    input.isBlocked
  ) {
    throw new OrderServiceError(403, "Seller is currently not accepting orders");
  }
}

export const NOTIFICATION_STATUS_RANK: Record<NotificationStatus, number> = {
  QUEUED: 0,
  SENDING: 1,
  FAILED: 1,
  SENT: 2,
  DELIVERED: 3,
} as const;

export function shouldTransitionNotificationStatus(
  current: NotificationStatus,
  next: NotificationStatus
): boolean {
  if (current === next) return false;
  const currentRank = NOTIFICATION_STATUS_RANK[current];
  const nextRank = NOTIFICATION_STATUS_RANK[next];
  if (current === "FAILED" && next === "SENT") return false;
  if (nextRank > currentRank) return true;
  return (
    ((current === "SENDING" || current === "SENT") && next === "FAILED") ||
    (current === "FAILED" && next === "SENDING")
  );
}

export interface TwilioFailureClassification {
  retryable: boolean;
  isPermanent: boolean;
  twilioCode: number | null;
  httpStatus: number | null;
  reason: string;
}

export function classifyTwilioFailure(error: unknown): TwilioFailureClassification {
  const errObj =
    typeof error === "object" && error !== null
      ? (error as {
          message?: unknown;
          status?: unknown;
          metaCode?: unknown;
          twilioCode?: unknown;
          code?: unknown;
        })
      : null;

  const message =
    error instanceof Error
      ? error.message
      : typeof errObj?.message === "string"
        ? errObj.message
        : typeof error === "string"
          ? error
          : "";

  if (typeof errObj?.metaCode === "number" && errObj.status !== 429 &&
      typeof errObj.status === "number" && errObj.status >= 400 && errObj.status < 500) {
    return {
      retryable: false, isPermanent: true, twilioCode: null,
      httpStatus: errObj.status, reason: "meta_" + errObj.metaCode,
    };
  }

  const twilioCode =
    error instanceof TwilioDeliveryError
      ? error.code
      : typeof errObj?.twilioCode === "number"
        ? errObj.twilioCode
        : typeof errObj?.code === "number"
          ? errObj.code
          : null;

  let httpStatus: number | null =
    typeof errObj?.status === "number" ? errObj.status : null;
  if (httpStatus === null && message) {
    const match = /Twilio API error \((\d{3})\)/.exec(message);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isInteger(parsed)) {
        httpStatus = parsed;
      }
    }
  }

  if (twilioCode !== null && PERMANENT_TWILIO_ERROR_CODES.has(twilioCode)) {
    return {
      retryable: false,
      isPermanent: true,
      twilioCode,
      httpStatus,
      reason: `permanent_${twilioCode}`,
    };
  }

  if (httpStatus === 429 || (httpStatus !== null && httpStatus >= 500)) {
    return {
      retryable: true,
      isPermanent: false,
      twilioCode,
      httpStatus,
      reason: `transient_${httpStatus}`,
    };
  }

  if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) {
    return {
      retryable: false,
      isPermanent: true,
      twilioCode,
      httpStatus,
      reason: `client_${httpStatus}`,
    };
  }

  if (
    message.includes("credentials are missing") ||
    message.includes("WhatsApp content") ||
    message.includes("HTTPS PUBLIC_BASE_URL")
  ) {
    return {
      retryable: false,
      isPermanent: true,
      twilioCode: null,
      httpStatus: null,
      reason: "missing_credentials",
    };
  }

  return {
    retryable: true,
    isPermanent: false,
    twilioCode,
    httpStatus,
    reason: "network_error",
  };
}

export function computeNotificationRetryDelayMs(attempts: number): number {
  return Math.pow(2, attempts) * 60_000;
}

export function computeNextNotificationFailureState(params: {
  attempts: number;
  nowMs: number;
  error: unknown;
}): {
  status: "FAILED";
  nextRetryAt: Date | null;
  lastError: string;
  classification: TwilioFailureClassification;
} {
  const classification = classifyTwilioFailure(params.error);
  const exhausted =
    !classification.retryable ||
    params.attempts >= NOTIFICATION_CONFIG.MAX_ATTEMPTS;

  const nextRetryAt = exhausted
    ? null
    : new Date(
        params.nowMs + computeNotificationRetryDelayMs(params.attempts)
      );

  return {
    status: "FAILED",
    nextRetryAt,
    lastError: classification.reason,
    classification,
  };
}

export function computeTwilioSignature(
  url: string,
  params: Record<string, string>,
  authToken: string
): string {
  const sortedKeys = Object.keys(params).sort();
  const data = sortedKeys.reduce((acc, key) => acc + key + params[key], url);
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function verifyTwilioWebhookSignature(input: {
  authToken: string | undefined;
  publicBaseUrl: string | undefined;
  headerSignature: string | null | undefined;
  formParams: Record<string, string>;
  pathname?: string;
}):
  | { ok: true }
  | { ok: false; reason: "MISSING_CONFIG" | "INVALID_SIGNATURE" } {
  const authToken = input.authToken?.trim();
  const publicBaseUrl = input.publicBaseUrl?.trim();
  if (!authToken || !publicBaseUrl) {
    return { ok: false, reason: "MISSING_CONFIG" };
  }

  const headerSignature = input.headerSignature?.trim();
  if (!headerSignature) {
    return { ok: false, reason: "INVALID_SIGNATURE" };
  }

  const pathname = input.pathname ?? "/api/v1/webhooks/twilio-status";
  const callbackUrl = `${publicBaseUrl.replace(/\/+$/, "")}${pathname}`;
  const expected = computeTwilioSignature(
    callbackUrl,
    input.formParams,
    authToken
  );

  if (!verifyConstantTimeSecret(headerSignature, expected)) {
    return { ok: false, reason: "INVALID_SIGNATURE" };
  }

  return { ok: true };
}

export function buildPendingExpiryUpdate(now: Date = new Date()) {
  return {
    where: {
      status: "PENDING" as const,
      expiresAt: { lte: now },
    },
    data: {
      status: "CANCELLED" as const,
      cancelledBy: "SYSTEM" as const,
      cancelledAt: now,
      cancelReason: PENDING_EXPIRY_CANCEL_REASON,
    },
  };
}

// ============================================================================
// Checkout Service
// ============================================================================

export interface CheckoutStorefrontRecord {
  pickupEnabled?: boolean;
  deliveryFees?: unknown;
  id: string;
  userId: string;
  slug: string;
  name: string;
  isActive: boolean;
  acceptingOrders: boolean;
  whatsappVerifiedAt: Date | null;
  whatsappNumber: string | null;
  paymentPolicy: PaymentPolicy;
  advancePercent: number | null;
}

export interface CheckoutProductRecord {
  id: string;
  title: string;
  pricePaise: number;
  inStock: boolean;
  isMadeToOrder: boolean;
  deletedAt: Date | null;
}

export interface CheckoutExistingOrderRecord extends OrderDtoInput {
  payloadHash: string;
}

export interface CreateOrderPersistInput {
  fulfillmentType: "PICKUP" | "DELIVERY";
  deliveryAddress: string | null;
  deliveryPincode: string | null;
  deliveryFeePaise: number;
  storefrontId: string;
  customerId: string;
  orderNumber: number;
  idempotencyKey: string;
  payloadHash: string;
  customerName: string;
  customerPhone: string;
  preferredPickupTime: string | null;
  notes: string;
  paymentPolicySnapshot: PaymentPolicy;
  advancePercentSnapshot: number | null;
  totalPaise: number;
  upfrontPaise: number;
  remainingPaise: number;
  expiresAt: Date;
  items: Array<{
    productId: string;
    titleSnapshot: string;
    unitPricePaise: number;
    quantity: number;
  }>;
}

export interface CheckoutTx {
  acquireAdvisoryLock: (lockKey: string) => Promise<void>;
  findStorefrontForCheckout: (
    storefrontId: string
  ) => Promise<CheckoutStorefrontRecord | null>;
  isCustomerBlocked: (input: {
    storefrontId: string;
    customerId: string;
    customerPhones: string[];
  }) => Promise<boolean>;
  findOrderByIdempotencyKey: (
    customerId: string,
    idempotencyKey: string
  ) => Promise<CheckoutExistingOrderRecord | null>;
  countPendingOrdersForCustomerAtStore: (
    storefrontId: string,
    customerId: string
  ) => Promise<number>;
  findProductsForCheckout: (
    storefrontId: string,
    productIds: string[]
  ) => Promise<CheckoutProductRecord[]>;
  incrementStorefrontOrderCounter: (storefrontId: string) => Promise<number>;
  createOrderWithNotification: (
    data: CreateOrderPersistInput
  ) => Promise<{ order: OrderDtoInput; notificationId: string | null }>;
}

export interface CreateOrderDeps {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (
    authUser: AuthUser
  ) => Promise<{ id: string; name: string; loginPhone: string | null }>;
  findStorefrontForCheckout: (
    storefrontId: string
  ) => Promise<CheckoutStorefrontRecord | null>;
  isCustomerBlocked: (input: {
    storefrontId: string;
    customerId: string;
    customerPhones: string[];
  }) => Promise<boolean>;
  findOrderByIdempotencyKey: (
    customerId: string,
    idempotencyKey: string
  ) => Promise<CheckoutExistingOrderRecord | null>;
  consumeRateLimit: (params: {
    key: string;
    limit: number;
    windowSeconds: number;
  }) => Promise<boolean>;
  runCheckoutTransaction: <T>(fn: (tx: CheckoutTx) => Promise<T>) => Promise<T>;
  now?: () => Date;
}

export interface CreateOrderResult {
  status: 200 | 201;
  order: CustomerOrderDto;
  notificationId: string | null;
  isReplay: boolean;
}

export async function createOrder(
  deps: CreateOrderDeps,
  rawJson: unknown
): Promise<CreateOrderResult> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }

  const user = await deps.upsertUser(authUser);

  const parsed = CheckoutOrderSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new OrderServiceError(
      400,
      parsed.error.issues[0]?.message || "Invalid order data"
    );
  }
  const data = parsed.data;

  // A pickup contact belongs only to the order. Never use it to update account identity.
  // Older clients omit this field when they already have a verified Clerk number.
  let normalizedPhone: string;
  try {
    normalizedPhone = normalizePickupPhone(data.customerPhone ?? authUser.verifiedPhone ?? "");
  } catch {
    throw new OrderServiceError(400, "Enter a valid 10-digit Indian mobile number for this order.", "INVALID_PICKUP_PHONE");
  }

  const delivery = data.fulfillmentType === "DELIVERY";
  if (delivery && (!data.deliveryPincode || !data.deliveryAddress ||
      data.expectedDeliveryFeePaise === undefined || data.expectedTotalPaise === undefined)) {
    throw new OrderServiceError(400, "Enter a delivery address, PIN code and confirm the delivery fee.");
  }
  const payloadHash = computePayloadHash({
    fulfillmentType: data.fulfillmentType,
    deliveryAddress: delivery ? data.deliveryAddress : null,
    ...(delivery ? { deliveryPincode: data.deliveryPincode, deliveryFeePaise: data.expectedDeliveryFeePaise } : {}),
    customerPhone: data.customerPhone !== undefined ? normalizedPhone : undefined,
    storefrontId: data.storefrontId,
    items: data.items,
    notes: data.notes,
    preferredPickupTime: data.preferredPickupTime,
  });

  const existing = await deps.findOrderByIdempotencyKey(
    user.id,
    data.idempotencyKey
  );
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new OrderServiceError(
        409,
        "Idempotency key already used with a different order payload"
      );
    }
    const dto = toOrderDto(existing, user.id) as CustomerOrderDto | null;
    if (!dto) {
      throw new OrderServiceError(404, "Order not found");
    }
    return {
      status: 200,
      order: dto,
      notificationId: null,
      isReplay: true,
    };
  }

  const storefront = await deps.findStorefrontForCheckout(data.storefrontId);
  if (!storefront) {
    throw new OrderServiceError(404, "Storefront not found");
  }

  if (user.id === storefront.userId) {
    throw new OrderServiceError(403, "You cannot place an order on your own shop");
  }

  const customerPhones = uniqueNonEmpty([normalizedPhone, authUser.verifiedPhone, user.loginPhone]);
  const blockedOutside = await deps.isCustomerBlocked({
    storefrontId: storefront.id,
    customerId: user.id,
    customerPhones,
  });

  validateCheckoutPreconditions({
    isActive: storefront.isActive,
    acceptingOrders: storefront.acceptingOrders,
    whatsappVerifiedAt: storefront.whatsappVerifiedAt,
    isBlocked: blockedOutside,
  });

  const userAllowed = await deps.consumeRateLimit({
    key: `order_user:${user.id}`,
    limit: ORDER_CAPS.MAX_ORDERS_PER_USER_PER_HOUR,
    windowSeconds: 3600,
  });
  if (!userAllowed) {
    throw new OrderServiceError(
      429,
      "Hourly order limit reached. Please try again later."
    );
  }

  const storeAllowed = await deps.consumeRateLimit({
    key: `order_store:${storefront.id}`,
    limit: ORDER_CAPS.MAX_ORDERS_PER_STORE_PER_HOUR,
    windowSeconds: 3600,
  });
  if (!storeAllowed) {
    throw new OrderServiceError(
      429,
      "This shop is receiving too many orders right now. Please try again shortly."
    );
  }

  const nowFn = deps.now ?? defaultNow;

  try {
    return await deps.runCheckoutTransaction(async (tx) => {
      await tx.acquireAdvisoryLock(`${storefront.id}:${user.id}`);

      const txStorefront = await tx.findStorefrontForCheckout(storefront.id);
      if (!txStorefront) {
        throw new OrderServiceError(404, "Storefront not found");
      }

      const blockedInside = await tx.isCustomerBlocked({
        storefrontId: txStorefront.id,
        customerId: user.id,
        customerPhones,
      });

      validateCheckoutPreconditions({
        isActive: txStorefront.isActive,
        acceptingOrders: txStorefront.acceptingOrders,
        whatsappVerifiedAt: txStorefront.whatsappVerifiedAt,
        isBlocked: blockedInside,
      });

      const txExisting = await tx.findOrderByIdempotencyKey(
        user.id,
        data.idempotencyKey
      );
      if (txExisting) {
        if (txExisting.payloadHash !== payloadHash) {
          throw new OrderServiceError(
            409,
            "Idempotency key already used with a different order payload"
          );
        }
        const dto = toOrderDto(txExisting, user.id) as CustomerOrderDto | null;
        if (!dto) {
          throw new OrderServiceError(404, "Order not found");
        }
        return {
          status: 200,
          order: dto,
          notificationId: null,
          isReplay: true,
        };
      }

      const fee = delivery
        ? readRates(txStorefront.deliveryFees).find(rate => rate.pincode === data.deliveryPincode)?.feePaise
        : 0;
      if (fee === undefined || (!delivery && txStorefront.pickupEnabled === false) ||
          (delivery && fee !== data.expectedDeliveryFeePaise)) {
        throw new OrderServiceError(409, "Pickup or delivery options changed. Review your cart.", "CART_DRIFT");
      }

      const pendingCount = await tx.countPendingOrdersForCustomerAtStore(
        txStorefront.id,
        user.id
      );
      if (
        pendingCount >= ORDER_CAPS.MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE
      ) {
        throw new OrderServiceError(
          429,
          "You already have 3 pending orders with this shop. Wait for the seller to respond before placing another."
        );
      }

      const productIds = data.items.map((item) => item.productId);
      const products = await tx.findProductsForCheckout(
        txStorefront.id,
        productIds
      );
      const productMap = new Map(products.map((p) => [p.id, p]));

      let totalPaise = 0;
      const lineItems: Array<{
        productId: string;
        titleSnapshot: string;
        unitPricePaise: number;
        quantity: number;
      }> = [];

      for (const reqItem of data.items) {
        const product = productMap.get(reqItem.productId);
        if (
          !product ||
          product.deletedAt !== null ||
          (!product.inStock && !product.isMadeToOrder)
        ) {
          throw new OrderServiceError(
            400,
            "One or more items are unavailable or out of stock"
          );
        }

        const lineTotal = product.pricePaise * reqItem.quantity;
        totalPaise += lineTotal;
        lineItems.push({
          productId: product.id,
          titleSnapshot: product.title,
          unitPricePaise: product.pricePaise,
          quantity: reqItem.quantity,
        });
      }

      totalPaise += fee;
      if (
        !Number.isSafeInteger(totalPaise) ||
        totalPaise <= 0 ||
        totalPaise > ORDER_CAPS.MAX_ORDER_TOTAL_PAISE
      ) {
        throw new OrderServiceError(
          400,
          "Order total exceeds maximum allowed limit"
        );
      }

      const { upfrontPaise, remainingPaise } = calculateOrderSplit(
        totalPaise,
        txStorefront.paymentPolicy,
        txStorefront.advancePercent
      );

      if (
        (data.expectedTotalPaise !== undefined &&
          data.expectedTotalPaise !== totalPaise) ||
        (data.expectedPaymentPolicy !== undefined &&
          data.expectedPaymentPolicy !== txStorefront.paymentPolicy) ||
        (data.expectedAdvancePercent !== undefined &&
          data.expectedAdvancePercent !== txStorefront.advancePercent)
      ) {
        throw new OrderServiceError(
          409,
          "Store prices or payment policy changed. Please review your cart.",
          "CART_DRIFT"
        );
      }

      if (txStorefront.paymentPolicy !== "FULL_ON_PICKUP" && upfrontPaise < 100) {
        throw new OrderServiceError(400, "Advance must be at least ₹1. Increase the order quantity.");
      }
      const orderNumber = await tx.incrementStorefrontOrderCounter(
        txStorefront.id
      );
      const now = nowFn();
      const expiresAt = new Date(
        now.getTime() + ORDER_CAPS.PENDING_ORDER_TTL_HOURS * 3_600_000
      );
      const customerName =
        stripInvisibleUnicode(user.name || authUser.name).trim() || "Customer";

      const created = await tx.createOrderWithNotification({
        storefrontId: txStorefront.id,
        customerId: user.id,
        orderNumber,
        idempotencyKey: data.idempotencyKey,
        payloadHash,
        customerName,
        customerPhone: normalizedPhone,
        fulfillmentType: data.fulfillmentType,
        deliveryPincode: delivery ? data.deliveryPincode! : null,
        deliveryAddress: delivery ? data.deliveryAddress! : null,
        deliveryFeePaise: fee,
        preferredPickupTime: data.preferredPickupTime,
        notes: data.notes,
        paymentPolicySnapshot: txStorefront.paymentPolicy,
        advancePercentSnapshot: txStorefront.advancePercent,
        totalPaise,
        upfrontPaise,
        remainingPaise,
        expiresAt,
        items: lineItems,
      });

      const dto = toOrderDto(created.order, user.id) as CustomerOrderDto | null;
      if (!dto) {
        throw new OrderServiceError(404, "Order not found");
      }

      return {
        status: 201,
        order: dto,
        notificationId: created.notificationId,
        isReplay: false,
      };
    });
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      const replay = await deps.findOrderByIdempotencyKey(
        user.id,
        data.idempotencyKey
      );
      if (replay) {
        if (replay.payloadHash !== payloadHash) {
          throw new OrderServiceError(
            409,
            "Idempotency key already used with a different order payload"
          );
        }
        const dto = toOrderDto(replay, user.id) as CustomerOrderDto | null;
        if (!dto) {
          throw new OrderServiceError(404, "Order not found");
        }
        return {
          status: 200,
          order: dto,
          notificationId: null,
          isReplay: true,
        };
      }
    }
    throw err;
  }
}

// ============================================================================
// Order Query Services (`listOrders`, `getOrderById`)
// ============================================================================

export interface ListOrdersDeps {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string }>;
  findSellerStorefrontId: (userId: string) => Promise<string | null>;
  findOrdersPage: (input: {
    role: "customer" | "seller";
    userId: string;
    storefrontId?: string;
    status?: OrderStatus;
    limit: number;
    cursor?: string;
  }) => Promise<OrderDtoInput[]>;
}

export async function listOrders(
  deps: ListOrdersDeps,
  queryInput: unknown
): Promise<{ orders: OrderDto[]; nextCursor: string | null }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const parsed = ListOrdersQuerySchema.safeParse(queryInput);
  if (!parsed.success) {
    throw new OrderServiceError(
      400,
      parsed.error.issues[0]?.message || "Invalid query parameters"
    );
  }
  const { role, status, limit, cursor } = parsed.data;

  let storefrontId: string | undefined;
  if (role === "seller") {
    const foundId = await deps.findSellerStorefrontId(user.id);
    if (!foundId) {
      return { orders: [], nextCursor: null };
    }
    storefrontId = foundId;
  }

  const rows = await deps.findOrdersPage({
    role,
    userId: user.id,
    storefrontId,
    status,
    limit: limit + 1,
    cursor,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor =
    hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;

  const orders: OrderDto[] = [];
  for (const row of pageRows) {
    const dto = toOrderDto(row, user.id);
    if (dto) orders.push(dto);
  }

  return { orders, nextCursor };
}

export interface GetOrderByIdDeps {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string }>;
  findOrderById: (orderId: string) => Promise<OrderDtoInput | null>;
}

export async function getOrderById(
  deps: GetOrderByIdDeps,
  orderId: string
): Promise<{ order: OrderDto }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const cleanId = stripInvisibleUnicode(orderId).trim();
  if (!cleanId) {
    throw new OrderServiceError(404, "Order not found");
  }

  const row = await deps.findOrderById(cleanId);
  const dto = row ? toOrderDto(row, user.id) : null;
  if (!dto) {
    throw new OrderServiceError(404, "Order not found");
  }

  return { order: dto };
}

// ============================================================================
// Atomic CAS Order Transitions
// ============================================================================

export interface OrderDisambiguationRecord {
  id: string;
  customerId: string;
  status: OrderStatus;
  expiresAt: Date | string;
  storefront: {
    userId: string;
    isActive: boolean;
  };
}

export interface OrderTransitionBaseDeps {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string }>;
  findOrderDisambiguation: (
    orderId: string
  ) => Promise<OrderDisambiguationRecord | null>;
  now?: () => Date;
}

export interface AcceptOrderDeps extends OrderTransitionBaseDeps {
  casAcceptOrder: (input: {
    orderId: string;
    sellerUserId: string;
    now: Date;
  }) => Promise<OrderDtoInput | null>;
}

export async function acceptOrder(
  deps: AcceptOrderDeps,
  orderId: string
): Promise<{ order: SellerOrderDto }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const cleanId = stripInvisibleUnicode(orderId).trim();
  if (!cleanId) {
    throw new OrderServiceError(404, "Order not found");
  }

  const now = (deps.now ?? defaultNow)();
  const updated = await deps.casAcceptOrder({
    orderId: cleanId,
    sellerUserId: user.id,
    now,
  });

  if (updated) {
    const dto = toOrderDto(updated, user.id) as SellerOrderDto | null;
    if (!dto || dto.viewerRole !== "SELLER") {
      throw new OrderServiceError(403, "Forbidden");
    }
    return { order: dto };
  }

  const current = await deps.findOrderDisambiguation(cleanId);
  if (!current) {
    throw new OrderServiceError(404, "Order not found");
  }
  if (current.storefront.userId !== user.id || !current.storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }
  if (
    current.status === "PENDING" &&
    new Date(current.expiresAt).getTime() <= now.getTime()
  ) {
    throw new OrderServiceError(410, "Order has expired");
  }
  throw new OrderServiceError(
    409,
    "Order cannot be accepted in its current state"
  );
}

export interface ReadyOrderDeps extends OrderTransitionBaseDeps {
  casReadyOrder: (input: {
    orderId: string;
    sellerUserId: string;
    now: Date;
  }) => Promise<OrderDtoInput | null>;
}

export async function readyOrder(
  deps: ReadyOrderDeps,
  orderId: string
): Promise<{ order: SellerOrderDto }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const cleanId = stripInvisibleUnicode(orderId).trim();
  if (!cleanId) {
    throw new OrderServiceError(404, "Order not found");
  }

  const now = (deps.now ?? defaultNow)();
  const updated = await deps.casReadyOrder({
    orderId: cleanId,
    sellerUserId: user.id,
    now,
  });

  if (updated) {
    const dto = toOrderDto(updated, user.id) as SellerOrderDto | null;
    if (!dto || dto.viewerRole !== "SELLER") {
      throw new OrderServiceError(403, "Forbidden");
    }
    return { order: dto };
  }

  const current = await deps.findOrderDisambiguation(cleanId);
  if (!current) {
    throw new OrderServiceError(404, "Order not found");
  }
  if (current.storefront.userId !== user.id || !current.storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }
  throw new OrderServiceError(
    409,
    "Check order status and confirm the required upfront payment before marking ready"
  );
}

export interface CompleteOrderDeps extends OrderTransitionBaseDeps {
  casCompleteOrder: (input: {
    orderId: string;
    sellerUserId: string;
    now: Date;
  }) => Promise<OrderDtoInput | null>;
  revalidateStore: (slug: string) => void;
}

export async function completeOrder(
  deps: CompleteOrderDeps,
  orderId: string
): Promise<{ order: SellerOrderDto }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const cleanId = stripInvisibleUnicode(orderId).trim();
  if (!cleanId) {
    throw new OrderServiceError(404, "Order not found");
  }

  const now = (deps.now ?? defaultNow)();
  const updated = await deps.casCompleteOrder({
    orderId: cleanId,
    sellerUserId: user.id,
    now,
  });

  if (updated) {
    const dto = toOrderDto(updated, user.id) as SellerOrderDto | null;
    if (!dto || dto.viewerRole !== "SELLER") {
      throw new OrderServiceError(403, "Forbidden");
    }
    deps.revalidateStore(updated.storefront.slug);
    return { order: dto };
  }

  const current = await deps.findOrderDisambiguation(cleanId);
  if (!current) {
    throw new OrderServiceError(404, "Order not found");
  }
  if (current.storefront.userId !== user.id || !current.storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }
  throw new OrderServiceError(
    409,
    "Order must be ready and fully paid before completion"
  );
}

export interface CancelOrderDeps extends OrderTransitionBaseDeps {
  casCancelOrder: (input: {
    orderId: string;
    actor: Extract<OrderActor, "CUSTOMER" | "SELLER">;
    actorUserId: string;
    now: Date;
    cancelReason?: string | null;
    refundNote?: string | null;
  }) => Promise<OrderDtoInput | null>;
}

export async function cancelOrder(
  deps: CancelOrderDeps,
  orderId: string,
  rawJson: unknown = {}
): Promise<{ order: OrderDto }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const cleanId = stripInvisibleUnicode(orderId).trim();
  if (!cleanId) {
    throw new OrderServiceError(404, "Order not found");
  }

  const parsed = CancelOrderSchema.safeParse(rawJson ?? {});
  if (!parsed.success) {
    throw new OrderServiceError(
      400,
      parsed.error.issues[0]?.message || "Invalid cancel payload"
    );
  }
  const { cancelReason, refundNote } = parsed.data;

  const existing = await deps.findOrderDisambiguation(cleanId);
  if (!existing) {
    throw new OrderServiceError(404, "Order not found");
  }

  const isSeller = existing.storefront.userId === user.id;
  const isCustomer = existing.customerId === user.id;
  if (!isSeller && !isCustomer) {
    throw new OrderServiceError(403, "Forbidden");
  }

  const actor: Extract<OrderActor, "CUSTOMER" | "SELLER"> = isSeller
    ? "SELLER"
    : "CUSTOMER";

  if (actor === "SELLER" && !existing.storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }

  if (actor === "CUSTOMER" && refundNote !== undefined && refundNote !== null) {
    throw new OrderServiceError(403, "Only sellers can set a refund note");
  }

  const now = (deps.now ?? defaultNow)();
  const updated = await deps.casCancelOrder({
    orderId: cleanId,
    actor,
    actorUserId: user.id,
    now,
    cancelReason,
    refundNote: actor === "SELLER" ? refundNote : undefined,
  });

  if (updated) {
    const dto = toOrderDto(updated, user.id);
    if (!dto) {
      throw new OrderServiceError(403, "Forbidden");
    }
    return { order: dto };
  }

  const current = await deps.findOrderDisambiguation(cleanId);
  if (!current) {
    throw new OrderServiceError(404, "Order not found");
  }
  if (actor === "SELLER" && !current.storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }
  if (
    actor === "CUSTOMER" &&
    current.status === "PENDING" &&
    new Date(current.expiresAt).getTime() <= now.getTime()
  ) {
    throw new OrderServiceError(410, "Order has expired");
  }
  throw new OrderServiceError(
    409,
    "Order cannot be cancelled in its current state"
  );
}

export interface MarkOrderPaidDeps extends OrderTransitionBaseDeps {
  casMarkOrderPaid: (input: {
    orderId: string;
    sellerUserId: string;
    paymentStatus?: PaymentStatus;
    refundNote?: string | null;
  }) => Promise<OrderDtoInput | null>;
}

export async function markOrderPaid(
  deps: MarkOrderPaidDeps,
  orderId: string,
  rawJson: unknown
): Promise<{ order: SellerOrderDto }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const cleanId = stripInvisibleUnicode(orderId).trim();
  if (!cleanId) {
    throw new OrderServiceError(404, "Order not found");
  }

  const parsed = MarkOrderPaidSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new OrderServiceError(
      400,
      parsed.error.issues[0]?.message || "Invalid payment update payload"
    );
  }
  const { paymentStatus, refundNote } = parsed.data;

  const updated = await deps.casMarkOrderPaid({
    orderId: cleanId,
    sellerUserId: user.id,
    paymentStatus,
    refundNote,
  });

  if (updated) {
    const dto = toOrderDto(updated, user.id) as SellerOrderDto | null;
    if (!dto || dto.viewerRole !== "SELLER") {
      throw new OrderServiceError(403, "Forbidden");
    }
    return { order: dto };
  }

  const current = await deps.findOrderDisambiguation(cleanId);
  if (!current) {
    throw new OrderServiceError(404, "Order not found");
  }
  if (current.storefront.userId !== user.id || !current.storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }
  throw new OrderServiceError(
    409,
    "Payment status cannot be updated in the order's current state"
  );
}

// ============================================================================
// Notification Claim & Send (`after()`), Twilio Webhook & 2-Phase Sweep
// ============================================================================

export interface ClaimedNotificationPayload {
  notificationId: string;
  orderId: string;
  orderNumber: number;
  orderStatus: OrderStatus;
  attempts: number;
  customerName: string;
  customerPhone: string;
  totalPaise: number;
  notes: string;
  preferredPickupTime?: string | null;
  items: SellerOrderAlertItem[];
  sellerWhatsappNumber: string | null;
}

export interface ClaimAndSendNotificationDeps {
  claimQueuedNotification: (
    notificationId: string,
    now: Date
  ) => Promise<ClaimedNotificationPayload | null>;
  markNotificationSent: (input: {
    attempts: number;
    notificationId: string;
    providerMessageId: string | null;
    notifiedAt: Date;
  }) => Promise<boolean>;
  markNotificationFailed: (input: {
    attempts: number;
    notificationId: string;
    nextRetryAt: Date | null;
    lastError: string;
  }) => Promise<boolean>;
  sendWhatsAppMessage: typeof sendOrderWhatsAppMessage;
  publicBaseUrl?: string;
  now?: () => Date;
}

function buildDashboardOrderUrl(
  publicBaseUrl: string | undefined,
  orderId: string
): string {
  const base = publicBaseUrl?.trim().replace(/\/+$/, "");
  return base ? `${base}/seller/orders/${orderId}` : `/seller/orders/${orderId}`;
}

export async function claimAndSendOrderNotification(
  deps: ClaimAndSendNotificationDeps,
  notificationId: string
): Promise<{ claimed: boolean; sent: boolean }> {
  const nowFn = deps.now ?? defaultNow;
  const claimNow = nowFn();

  const claimed = await deps.claimQueuedNotification(notificationId, claimNow);
  if (!claimed) {
    return { claimed: false, sent: false };
  }

  if (!claimed.sellerWhatsappNumber || claimed.orderStatus === "CANCELLED") {
    await deps.markNotificationFailed({
      attempts: claimed.attempts,
      notificationId: claimed.notificationId,
      nextRetryAt: null,
      lastError:
        claimed.orderStatus === "CANCELLED"
          ? "order_cancelled"
          : "missing_seller_whatsapp",
    });
    return { claimed: true, sent: false };
  }

  const details = {
    orderNumber: claimed.orderNumber,
    customerName: claimed.customerName,
    customerPhone: claimed.customerPhone,
    totalPaise: claimed.totalPaise,
    items: claimed.items,
    preferredPickupTime: claimed.preferredPickupTime,
    notes: claimed.notes,
    dashboardUrl: buildDashboardOrderUrl(deps.publicBaseUrl, claimed.orderId),
  };

  let result;
  try {
    result = await deps.sendWhatsAppMessage({
      toPhoneE164: claimed.sellerWhatsappNumber,
      template: { kind: "order", details, orderId: claimed.orderId },
      body: buildSellerOrderAlertMessage(details),
    });
  } catch (err) {
    const failureState = computeNextNotificationFailureState({
      attempts: claimed.attempts,
      nowMs: nowFn().getTime(),
      error: err,
    });
    await deps.markNotificationFailed({
      attempts: claimed.attempts,
      notificationId: claimed.notificationId,
      nextRetryAt: failureState.nextRetryAt,
      lastError: failureState.lastError,
    });
    return { claimed: true, sent: false };
  }
  const recorded = await deps.markNotificationSent({
    attempts: claimed.attempts,
    notificationId: claimed.notificationId,
    providerMessageId: result.providerMessageId,
    notifiedAt: nowFn(),
  });
  return { claimed: true, sent: recorded };
}

export interface TwilioWebhookNotificationRecord {
  id: string;
  status: NotificationStatus;
  attempts: number;
  notifiedAt: Date | null;
}

export interface TwilioWebhookDeps {
  twilioAuthToken: string | undefined;
  publicBaseUrl: string | undefined;
  findNotificationByProviderMessageId: (
    providerMessageId: string
  ) => Promise<TwilioWebhookNotificationRecord | null>;
  applyWebhookStatusUpdate: (input: {
    providerMessageId: string;
    notificationId: string;
    nextStatus: NotificationStatus;
    notifiedAt?: Date;
    nextRetryAt?: Date | null;
    lastError?: string | null;
  }) => Promise<boolean>;
  now?: () => Date;
}

function mapTwilioMessageStatus(rawStatus: string): NotificationStatus | null {
  switch (rawStatus.trim().toLowerCase()) {
    case "queued":
    case "accepted":
      return "QUEUED";
    case "sending":
      return "SENDING";
    case "sent":
      return "SENT";
    case "delivered":
    case "read":
      return "DELIVERED";
    case "failed":
    case "undelivered":
    case "canceled":
      return "FAILED";
    default:
      return null;
  }
}

export async function handleTwilioStatusWebhook(
  deps: TwilioWebhookDeps,
  input: {
    headerSignature: string | null | undefined;
    formParams: Record<string, string>;
  }
): Promise<{ ok: true; updated: boolean }> {
  const sigCheck = verifyTwilioWebhookSignature({
    authToken: deps.twilioAuthToken,
    publicBaseUrl: deps.publicBaseUrl,
    headerSignature: input.headerSignature,
    formParams: input.formParams,
  });

  if (!sigCheck.ok) {
    if (sigCheck.reason === "MISSING_CONFIG") {
      throw new OrderServiceError(503, "Webhook verification is not configured");
    }
    throw new OrderServiceError(403, "Invalid Twilio signature");
  }

  const messageSid = input.formParams.MessageSid?.trim();
  const messageStatusRaw = input.formParams.MessageStatus?.trim();
  if (!messageSid || !messageStatusRaw) {
    throw new OrderServiceError(400, "Missing MessageSid or MessageStatus");
  }

  const mappedStatus = mapTwilioMessageStatus(messageStatusRaw);
  if (!mappedStatus) {
    return { ok: true, updated: false };
  }

  const existing = await deps.findNotificationByProviderMessageId(messageSid);
  if (!existing) {
    throw new OrderServiceError(503, "Notification not found yet");
  }

  if (!shouldTransitionNotificationStatus(existing.status, mappedStatus)) {
    return { ok: true, updated: false };
  }

  const now = (deps.now ?? defaultNow)();

  if (mappedStatus === "SENT" || mappedStatus === "DELIVERED") {
    const updated = await deps.applyWebhookStatusUpdate({
      providerMessageId: messageSid,
      notificationId: existing.id,
      nextStatus: mappedStatus,
      notifiedAt: existing.notifiedAt ?? now,
      nextRetryAt: null,
      lastError: null,
    });
    return { ok: true, updated };
  }

  if (mappedStatus === "FAILED") {
    const rawCode = input.formParams.ErrorCode?.trim();
    const parsedCode =
      rawCode && /^\d+$/.test(rawCode) ? Number(rawCode) : null;
    const classification = classifyTwilioFailure({
      twilioCode: parsedCode,
      message: parsedCode ? `Twilio webhook error ${parsedCode}` : "Twilio webhook failed",
    });

    const exhausted =
      !classification.retryable ||
      existing.attempts >= NOTIFICATION_CONFIG.MAX_ATTEMPTS;

    const nextRetryAt = exhausted
      ? null
      : new Date(
          now.getTime() +
            computeNotificationRetryDelayMs(Math.max(1, existing.attempts))
        );

    const lastError =
      classification.isPermanent && parsedCode !== null
        ? `permanent_${parsedCode}`
        : parsedCode !== null
          ? `webhook_${parsedCode}`
          : "webhook_failed";

    const updated = await deps.applyWebhookStatusUpdate({
      providerMessageId: messageSid,
      notificationId: existing.id,
      nextStatus: "FAILED",
      nextRetryAt,
      lastError,
    });
    return { ok: true, updated };
  }

  const updated = await deps.applyWebhookStatusUpdate({
    providerMessageId: messageSid,
    notificationId: existing.id,
    nextStatus: mappedStatus,
  });
  return { ok: true, updated };
}

export type SweepNotificationOutcome = { attempts: number } & (
  | {
      notificationId: string;
      outcome: "SENT";
      providerMessageId: string | null;
      notifiedAt: Date;
    }
  | {
      notificationId: string;
      outcome: "FAILED";
      nextRetryAt: Date | null;
      lastError: string;
    });

export interface InternalSweepDeps {
  sweepSecret: string | undefined;
  expirePendingOrders: (now: Date) => Promise<number>;
  claimDueNotificationsTx: (input: {
    now: Date;
    staleCutoff: Date;
    maxAttempts: number;
    limit: number;
  }) => Promise<ClaimedNotificationPayload[]>;
  sendWhatsAppMessage: typeof sendOrderWhatsAppMessage;
  applySweepNotificationOutcomesTx: (
    outcomes: SweepNotificationOutcome[]
  ) => Promise<number | void>;
  publicBaseUrl?: string;
  now?: () => Date;
}

export interface InternalSweepResult {
  expiredOrdersCount: number;
  claimedNotificationsCount: number;
  sentCount: number;
  failedCount: number;
}

function extractBearerToken(headerValue: string | null | undefined): string {
  if (!headerValue) return "";
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match ? match[1].trim() : "";
}

export async function runInternalSweep(
  deps: InternalSweepDeps,
  authorizationHeader: string | null | undefined
): Promise<InternalSweepResult> {
  const expectedSecret = deps.sweepSecret?.trim();
  if (!expectedSecret) {
    throw new OrderServiceError(503, "Sweep secret is not configured");
  }

  const providedToken = extractBearerToken(authorizationHeader);
  if (!verifyConstantTimeSecret(providedToken, expectedSecret)) {
    throw new OrderServiceError(401, "Unauthorized");
  }

  const nowFn = deps.now ?? defaultNow;
  const now = nowFn();
  const staleCutoff = new Date(now.getTime() - STALE_NOTIFICATION_CLAIM_MS);

  const expiredOrdersCount = await deps.expirePendingOrders(now);

  const claimed = await deps.claimDueNotificationsTx({
    now,
    staleCutoff,
    maxAttempts: NOTIFICATION_CONFIG.MAX_ATTEMPTS,
    limit: SWEEP_NOTIFICATION_BATCH_LIMIT,
  });

  if (claimed.length === 0) {
    return {
      expiredOrdersCount,
      claimedNotificationsCount: 0,
      sentCount: 0,
      failedCount: 0,
    };
  }

  let sentCount = 0;
  let failedCount = 0;

  async function dispatch(item: ClaimedNotificationPayload) {
    const persist = async (outcome: SweepNotificationOutcome) => {
      const count = await deps.applySweepNotificationOutcomesTx([outcome]);
      return count === undefined || count === 1;
    };
    if (!item.sellerWhatsappNumber || item.orderStatus === "CANCELLED") {
      await persist({
        attempts: item.attempts,
        notificationId: item.notificationId,
        outcome: "FAILED",
        nextRetryAt: null,
        lastError:
          item.orderStatus === "CANCELLED"
            ? "order_cancelled"
            : "missing_seller_whatsapp",
      });
      failedCount += 1;
      return;
    }

    const details = {
      orderNumber: item.orderNumber,
      customerName: item.customerName,
      customerPhone: item.customerPhone,
      totalPaise: item.totalPaise,
      items: item.items,
      preferredPickupTime: item.preferredPickupTime,
      notes: item.notes,
      dashboardUrl: buildDashboardOrderUrl(deps.publicBaseUrl, item.orderId),
    };

    let res;
    try {
      res = await deps.sendWhatsAppMessage({
        toPhoneE164: item.sellerWhatsappNumber,
        template: { kind: "order", details, orderId: item.orderId },
        body: buildSellerOrderAlertMessage(details),
      });
    } catch (err) {
      const failure = computeNextNotificationFailureState({
        attempts: item.attempts,
        nowMs: nowFn().getTime(),
        error: err,
      });
      await persist({
        attempts: item.attempts,
        notificationId: item.notificationId,
        outcome: "FAILED",
        nextRetryAt: failure.nextRetryAt,
        lastError: failure.lastError,
      });
      failedCount += 1;
      return;
    }
    const saved = await persist({
      attempts: item.attempts,
      notificationId: item.notificationId,
      outcome: "SENT",
      providerMessageId: res.providerMessageId,
      notifiedAt: nowFn(),
    });
    if (saved) sentCount += 1;
    else failedCount += 1;
  }

  for (let i = 0; i < claimed.length; i += 4) {
    await Promise.all(claimed.slice(i, i + 4).map(dispatch));
  }

  return {
    expiredOrdersCount,
    claimedNotificationsCount: claimed.length,
    sentCount,
    failedCount,
  };
}

// ============================================================================
// Customer Blocking (`D5-05`)
// ============================================================================

export interface BlockedCustomerDto {
  id: string;
  storefrontId: string;
  customerId: string;
  customerPhone: string;
  reason: string;
  createdAt: string;
}

export interface SellerStorefrontSummary {
  id: string;
  userId: string;
  isActive: boolean;
}

export interface ListBlockedCustomersDeps {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string }>;
  findSellerStorefront: (userId: string) => Promise<SellerStorefrontSummary | null>;
  findBlockedCustomersByStorefront: (
    storefrontId: string
  ) => Promise<Array<Omit<BlockedCustomerDto, "createdAt"> & { createdAt: Date | string }>>;
}

export async function listBlockedCustomers(
  deps: ListBlockedCustomersDeps
): Promise<{ blockedCustomers: BlockedCustomerDto[] }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const storefront = await deps.findSellerStorefront(user.id);
  if (!storefront) {
    throw new OrderServiceError(400, "Please create a storefront first");
  }
  if (!storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }

  const rows = await deps.findBlockedCustomersByStorefront(storefront.id);
  return {
    blockedCustomers: rows.map((row) => ({
      id: row.id,
      storefrontId: row.storefrontId,
      customerId: row.customerId,
      customerPhone: row.customerPhone,
      reason: row.reason,
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt.toISOString()
          : row.createdAt,
    })),
  };
}

export interface BlockCustomerTx {
  findOrderOnStorefront: (
    storefrontId: string,
    orderId: string
  ) => Promise<{ customerId: string; customerPhone: string } | null>;
  findUserById: (
    userId: string
  ) => Promise<{ id: string; loginPhone: string | null } | null>;
  findLatestCustomerOrderPhone: (
    storefrontId: string,
    customerId: string
  ) => Promise<string | null>;
  findLatestOrderByPhoneOnStorefront: (
    storefrontId: string,
    customerPhone: string
  ) => Promise<{ customerId: string; customerPhone: string } | null>;
  findUserByLoginPhone: (
    customerPhone: string
  ) => Promise<{ id: string; loginPhone: string | null } | null>;
  upsertBlockedCustomer: (input: {
    storefrontId: string;
    customerId: string;
    customerPhone: string;
    reason: string;
  }) => Promise<Omit<BlockedCustomerDto, "createdAt"> & { createdAt: Date | string }>;
  autoCancelPendingOrders: (input: {
    storefrontId: string;
    customerId: string;
    now: Date;
    cancelReason: string;
  }) => Promise<string[]>;
}

export interface BlockCustomerDeps {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string }>;
  findSellerStorefront: (userId: string) => Promise<SellerStorefrontSummary | null>;
  runBlockTransaction: <T>(fn: (tx: BlockCustomerTx) => Promise<T>) => Promise<T>;
  now?: () => Date;
}

export async function blockCustomer(
  deps: BlockCustomerDeps,
  rawJson: unknown
): Promise<{
  blockedCustomer: BlockedCustomerDto;
  cancelledOrderIds: string[];
}> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const storefront = await deps.findSellerStorefront(user.id);
  if (!storefront) {
    throw new OrderServiceError(400, "Please create a storefront first");
  }
  if (!storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }

  const parsed = BlockCustomerSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new OrderServiceError(
      400,
      parsed.error.issues[0]?.message || "Invalid block customer request"
    );
  }
  const data = parsed.data;

  let normalizedInputPhone: string | null = null;
  if (data.customerPhone) {
    try {
      normalizedInputPhone = normalizeIndianPhone(data.customerPhone);
    } catch (err) {
      throw new OrderServiceError(
        400,
        err instanceof Error
          ? err.message
          : "Please enter a valid 10-digit Indian mobile number"
      );
    }
  }

  const now = (deps.now ?? defaultNow)();

  return deps.runBlockTransaction(async (tx) => {
    let targetCustomerId: string;
    let targetCustomerPhone: string;

    if (data.orderId) {
      const order = await tx.findOrderOnStorefront(storefront.id, data.orderId);
      if (!order) {
        throw new OrderServiceError(404, "Order not found");
      }
      targetCustomerId = order.customerId;
      targetCustomerPhone = normalizedInputPhone ?? order.customerPhone;
    } else if (data.customerId) {
      const targetUser = await tx.findUserById(data.customerId);
      if (!targetUser) {
        throw new OrderServiceError(404, "Customer not found");
      }
      const latestOrderPhone = await tx.findLatestCustomerOrderPhone(
        storefront.id,
        targetUser.id
      );
      targetCustomerId = targetUser.id;
      targetCustomerPhone =
        normalizedInputPhone ??
        latestOrderPhone ??
        targetUser.loginPhone ??
        "";
    } else {
      const phone = normalizedInputPhone!;
      const orderMatch = await tx.findLatestOrderByPhoneOnStorefront(
        storefront.id,
        phone
      );
      if (orderMatch) {
        targetCustomerId = orderMatch.customerId;
        targetCustomerPhone = phone;
      } else {
        const userMatch = await tx.findUserByLoginPhone(phone);
        if (!userMatch) {
          throw new OrderServiceError(404, "Customer not found");
        }
        targetCustomerId = userMatch.id;
        targetCustomerPhone = phone;
      }
    }

    if (targetCustomerId === storefront.userId) {
      throw new OrderServiceError(400, "You cannot block yourself");
    }

    const record = await tx.upsertBlockedCustomer({
      storefrontId: storefront.id,
      customerId: targetCustomerId,
      customerPhone: targetCustomerPhone,
      reason: data.reason,
    });

    // An unverified pickup number can be shared or mistyped. Only cancel this account's orders.
    const cancelledOrderIds = await tx.autoCancelPendingOrders({
      storefrontId: storefront.id,
      customerId: targetCustomerId,
      now,
      cancelReason: BLOCKED_AUTO_CANCEL_REASON,
    });

    return {
      blockedCustomer: {
        id: record.id,
        storefrontId: record.storefrontId,
        customerId: record.customerId,
        customerPhone: record.customerPhone,
        reason: record.reason,
        createdAt:
          record.createdAt instanceof Date
            ? record.createdAt.toISOString()
            : record.createdAt,
      },
      cancelledOrderIds,
    };
  });
}

export interface UnblockCustomerDeps {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string }>;
  findSellerStorefront: (userId: string) => Promise<SellerStorefrontSummary | null>;
  deleteBlockedCustomer: (
    storefrontId: string,
    blockedCustomerId: string
  ) => Promise<boolean>;
}

export async function unblockCustomer(
  deps: UnblockCustomerDeps,
  blockedCustomerId: string
): Promise<{ ok: true }> {
  const authUser = await deps.getAuthUser();
  if (!authUser) {
    throw new OrderServiceError(401, "Authentication required");
  }
  const user = await deps.upsertUser(authUser);

  const cleanId = stripInvisibleUnicode(blockedCustomerId).trim();
  if (!cleanId) {
    throw new OrderServiceError(404, "Blocked customer not found");
  }

  const storefront = await deps.findSellerStorefront(user.id);
  if (!storefront) {
    throw new OrderServiceError(400, "Please create a storefront first");
  }
  if (!storefront.isActive) {
    throw new OrderServiceError(403, "Forbidden");
  }

  const deleted = await deps.deleteBlockedCustomer(storefront.id, cleanId);
  if (!deleted) {
    throw new OrderServiceError(404, "Blocked customer not found");
  }

  return { ok: true };
}

// ============================================================================
// Prisma Default Dependency Factories (Lazy — zero connection at import time)
// ============================================================================

const CHECKOUT_STOREFRONT_SELECT = {
  id: true,
  userId: true,
  slug: true,
  name: true,
  isActive: true,
  acceptingOrders: true,
  pickupEnabled: true,
  deliveryFees: true,
  whatsappVerifiedAt: true,
  whatsappNumber: true,
  paymentPolicy: true,
  advancePercent: true,
} as const;

const ORDER_DISAMBIGUATION_SELECT = {
  id: true,
  customerId: true,
  status: true,
  expiresAt: true,
  storefront: {
    select: {
      userId: true,
      isActive: true,
    },
  },
} as const;

export function createPrismaCheckoutDeps(): CreateOrderDeps {
  return {
    getAuthUser: getAuthUserFromClerk,
    upsertUser: upsertUserFromAuth,
    findStorefrontForCheckout: (storefrontId) =>
      prisma.storefront.findUnique({
        where: { id: storefrontId },
        select: CHECKOUT_STOREFRONT_SELECT,
      }),
    isCustomerBlocked: async ({ storefrontId, customerId, customerPhones }) => {
      const count = await prisma.blockedCustomer.count({
        where: {
          storefrontId,
          OR: [
            { customerId },
            ...(customerPhones.length > 0
              ? [{ customerPhone: { in: customerPhones } }]
              : []),
          ],
        },
      });
      return count > 0;
    },
    findOrderByIdempotencyKey: (customerId, idempotencyKey) =>
      prisma.order.findUnique({
        where: {
          customerId_idempotencyKey: { customerId, idempotencyKey },
        },
        select: {
          ...ORDER_DTO_SELECT,
          payloadHash: true,
        },
      }),
    consumeRateLimit: consumeAtomicRateLimit,
    runCheckoutTransaction: (fn) =>
      prisma.$transaction(async (tx) => {
        const adapter: CheckoutTx = {
          acquireAdvisoryLock: async (lockKey) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
          },
          findStorefrontForCheckout: async (storefrontId) => {
            await tx.$executeRaw`SELECT id FROM "storefronts" WHERE id = ${storefrontId} FOR UPDATE`;
            return tx.storefront.findUnique({
              where: { id: storefrontId },
              select: CHECKOUT_STOREFRONT_SELECT,
            });
          },
          isCustomerBlocked: async ({
            storefrontId,
            customerId,
            customerPhones,
          }) => {
            const count = await tx.blockedCustomer.count({
              where: {
                storefrontId,
                OR: [
                  { customerId },
                  ...(customerPhones.length > 0
                    ? [{ customerPhone: { in: customerPhones } }]
                    : []),
                ],
              },
            });
            return count > 0;
          },
          findOrderByIdempotencyKey: (customerId, idempotencyKey) =>
            tx.order.findUnique({
              where: {
                customerId_idempotencyKey: { customerId, idempotencyKey },
              },
              select: {
                ...ORDER_DTO_SELECT,
                payloadHash: true,
              },
            }),
          countPendingOrdersForCustomerAtStore: (storefrontId, customerId) =>
            tx.order.count({
              where: {
                storefrontId,
                customerId,
                status: "PENDING",
              },
            }),
          findProductsForCheckout: async (storefrontId, productIds) => {
            await tx.$executeRaw`SELECT id FROM "products" WHERE "storefrontId" = ${storefrontId}
              AND id = ANY(${productIds}::text[]) ORDER BY id FOR SHARE`;
            return tx.product.findMany({
              where: {
                storefrontId,
                id: { in: productIds },
                deletedAt: null,
              },
              select: {
                id: true,
                title: true,
                pricePaise: true,
                inStock: true,
                isMadeToOrder: true,
                deletedAt: true,
              },
            });
          },
          incrementStorefrontOrderCounter: async (storefrontId) => {
            const updated = await tx.storefront.update({
              where: { id: storefrontId },
              data: { orderCounter: { increment: 1 } },
              select: { orderCounter: true },
            });
            return updated.orderCounter;
          },
          createOrderWithNotification: async (data) => {
            const pickup = await tx.storefront.findUniqueOrThrow({
              where: { id: data.storefrontId },
              select: { fullAddress: true, landmark: true, whatsappNumber: true, upiId: true },
            });
            const createdOrder = await tx.order.create({
              data: {
                fullAddressSnapshot: pickup.fullAddress,
                landmarkSnapshot: pickup.landmark,
                whatsappNumberSnapshot: pickup.whatsappNumber,
                upiIdSnapshot: data.paymentPolicySnapshot === "FULL_ON_PICKUP" ? null : pickup.upiId,
                storefrontId: data.storefrontId,
                customerId: data.customerId,
                orderNumber: data.orderNumber,
                idempotencyKey: data.idempotencyKey,
                payloadHash: data.payloadHash,
                orderType: "STANDARD",
                fulfillmentType: data.fulfillmentType,
                deliveryAddress: data.deliveryAddress,
                deliveryPincode: data.deliveryPincode,
                deliveryFeePaise: data.deliveryFeePaise,
                customerName: data.customerName,
                customerPhone: data.customerPhone,
                preferredPickupTime: data.preferredPickupTime,
                notes: data.notes,
                paymentPolicySnapshot: data.paymentPolicySnapshot,
                advancePercentSnapshot: data.advancePercentSnapshot,
                totalPaise: data.totalPaise,
                upfrontPaise: data.upfrontPaise,
                remainingPaise: data.remainingPaise,
                paymentStatus: "UNPAID",
                status: "PENDING",
                expiresAt: data.expiresAt,
                items: {
                  create: data.items,
                },
              },
              select: ORDER_DTO_SELECT,
            });
            await tx.$executeRaw`
              INSERT INTO "seller_push_jobs" ("orderId", "endpoint", "sessionId")
              SELECT ${createdOrder.id}, endpoint, "sessionId" FROM seller_push_subscriptions
              WHERE "storefrontId" = ${data.storefrontId}
            `;
            return {
              order: createdOrder,
              notificationId: null,
            };
          },
        };
        return fn(adapter);
      }, process.env.NODE_ENV === "development" ? { timeout: 30_000 } : undefined),
  };
}

export function createPrismaListOrdersDeps(): ListOrdersDeps {
  return {
    getAuthUser: getAuthUserFromClerk,
    upsertUser: upsertUserFromAuth,
    findSellerStorefrontId: async (userId) => {
      const sf = await prisma.storefront.findUnique({
        where: { userId },
        select: { id: true },
      });
      return sf?.id ?? null;
    },
    findOrdersPage: async ({
      role,
      userId,
      storefrontId,
      status,
      limit,
      cursor,
    }) =>
      prisma.order.findMany({
        where: {
          ...(role === "customer"
            ? { customerId: userId }
            : { storefrontId }),
          ...(status ? { status } : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: ORDER_DTO_SELECT,
      }),
  };
}

export function createPrismaGetOrderDeps(): GetOrderByIdDeps {
  return {
    getAuthUser: getAuthUserFromClerk,
    upsertUser: upsertUserFromAuth,
    findOrderById: (orderId) =>
      prisma.order.findUnique({
        where: { id: orderId },
        select: ORDER_DTO_SELECT,
      }),
  };
}

export function createPrismaOrderTransitionDeps(options?: {
  revalidateStore?: (slug: string) => void;
}) {
  const findOrderDisambiguation = (orderId: string) =>
    prisma.order.findUnique({
      where: { id: orderId },
      select: ORDER_DISAMBIGUATION_SELECT,
    });

  return {
    accept: {
      getAuthUser: getAuthUserFromClerk,
      upsertUser: upsertUserFromAuth,
      findOrderDisambiguation,
      casAcceptOrder: ({ orderId, sellerUserId, now }) =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.order.updateMany({
            where: {
              id: orderId,
              status: "PENDING",
              expiresAt: { gt: now },
              storefront: { userId: sellerUserId, isActive: true },
            },
            data: {
              status: "ACCEPTED",
              acceptedAt: now,
            },
          });
          if (updated.count === 0) return null;
          return tx.order.findUnique({
            where: { id: orderId },
            select: ORDER_DTO_SELECT,
          });
        }),
    } satisfies AcceptOrderDeps,

    ready: {
      getAuthUser: getAuthUserFromClerk,
      upsertUser: upsertUserFromAuth,
      findOrderDisambiguation,
      casReadyOrder: ({ orderId, sellerUserId, now }) =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.order.updateMany({
            where: {
              id: orderId,
              status: "ACCEPTED",
              OR: [
                { paymentPolicySnapshot: "FULL_ON_PICKUP" },
                { paymentPolicySnapshot: "ADVANCE_PERCENT", paymentStatus: "ADVANCE_PAID" },
                { paymentStatus: "PAID" },
              ],
              storefront: { userId: sellerUserId, isActive: true },
            },
            data: {
              status: "READY",
              readyAt: now,
            },
          });
          if (updated.count === 0) return null;
          return tx.order.findUnique({
            where: { id: orderId },
            select: ORDER_DTO_SELECT,
          });
        }),
    } satisfies ReadyOrderDeps,

    complete: {
      getAuthUser: getAuthUserFromClerk,
      upsertUser: upsertUserFromAuth,
      findOrderDisambiguation,
      casCompleteOrder: ({ orderId, sellerUserId, now }) =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.order.updateMany({
            where: {
              id: orderId,
              status: "READY",
              paymentStatus: "PAID",
              storefront: { userId: sellerUserId, isActive: true },
            },
            data: {
              status: "COMPLETED",
              completedAt: now,
            },
          });
          if (updated.count === 0) return null;
          return tx.order.findUnique({
            where: { id: orderId },
            select: ORDER_DTO_SELECT,
          });
        }),
      revalidateStore: options?.revalidateStore ?? (() => {}),
    } satisfies CompleteOrderDeps,

    cancel: {
      getAuthUser: getAuthUserFromClerk,
      upsertUser: upsertUserFromAuth,
      findOrderDisambiguation,
      casCancelOrder: ({
        orderId,
        actor,
        actorUserId,
        now,
        cancelReason,
        refundNote,
      }) =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.order.updateMany({
            where:
              actor === "SELLER"
                ? {
                    id: orderId,
                    status: { in: ["PENDING", "QUOTED", "ACCEPTED", "READY"] },
                    storefront: { userId: actorUserId, isActive: true },
                  }
                : {
                    id: orderId,
                    customerId: actorUserId,
                    OR: [
                      { status: "PENDING", expiresAt: { gt: now } },
                      { status: "QUOTED" },
                    ],
                  },
            data: {
              status: "CANCELLED",
              cancelledAt: now,
              cancelledBy: actor as CancelledBy,
              ...(cancelReason !== undefined ? { cancelReason } : {}),
              ...(actor === "SELLER" && refundNote !== undefined
                ? { refundNote }
                : {}),
            },
          });
          if (updated.count === 0) return null;
          return tx.order.findUnique({
            where: { id: orderId },
            select: ORDER_DTO_SELECT,
          });
        }),
    } satisfies CancelOrderDeps,

    markPaid: {
      getAuthUser: getAuthUserFromClerk,
      upsertUser: upsertUserFromAuth,
      findOrderDisambiguation,
      casMarkOrderPaid: ({
        orderId,
        sellerUserId,
        paymentStatus,
        refundNote,
      }) =>
        prisma.$transaction(async (tx) => {
          const before = await tx.order.findFirst({
            where: { id: orderId, storefront: { userId: sellerUserId, isActive: true } },
            select: { paymentStatus: true, totalPaise: true, upfrontPaise: true },
          });
          if (!before) return null;
          if ((paymentStatus === "ADVANCE_PAID" || paymentStatus === "UNPAID") &&
              before.paymentStatus !== "UNPAID") return null;
          const allowedStatuses: OrderStatus[] =
            paymentStatus !== undefined
              ? ["ACCEPTED", "READY", "COMPLETED"]
              : ["ACCEPTED", "READY", "COMPLETED", "CANCELLED"];

          const updated = await tx.order.updateMany({
            where: {
              id: orderId,
              status: { in: allowedStatuses },
              paymentStatus: before.paymentStatus,
              ...(paymentStatus === "ADVANCE_PAID" ? {
                paymentPolicySnapshot: "ADVANCE_PERCENT" as const,
                upfrontPaise: { gt: 0 },
              } : {}),
              storefront: { userId: sellerUserId, isActive: true },
            },
            data: {
              ...(paymentStatus !== undefined ? { paymentStatus } : {}),
              ...(refundNote !== undefined ? { refundNote } : {}),
            },
          });
          if (updated.count === 0) return null;
          if (paymentStatus && paymentStatus !== before.paymentStatus) {
            const receivedPaise = paymentStatus === "PAID" ? before.totalPaise : before.upfrontPaise;
            if (receivedPaise === null) throw new OrderServiceError(409, "Missing payment amount");
            await tx.paymentEvent.create({
              data: { orderId, sellerUserId, previous: before.paymentStatus, confirmed: paymentStatus, receivedPaise },
            });
          }
          return tx.order.findUnique({
            where: { id: orderId },
            select: ORDER_DTO_SELECT,
          });
        }),
    } satisfies MarkOrderPaidDeps,
  };
}

export function createPrismaNotificationSendDeps(
  publicBaseUrl = process.env.PUBLIC_BASE_URL
): ClaimAndSendNotificationDeps {
  return {
    publicBaseUrl,
    sendWhatsAppMessage: sendOrderWhatsAppMessage,
    claimQueuedNotification: (notificationId, now) =>
      prisma.$transaction(async (tx) => {
        const res = await tx.orderNotification.updateMany({
          where: {
            id: notificationId,
            status: "QUEUED",
          },
          data: {
            status: "SENDING",
            attempts: { increment: 1 },
            providerMessageId: null,
            updatedAt: now,
          },
        });
        if (res.count === 0) return null;

        const row = await tx.orderNotification.findUnique({
          where: { id: notificationId },
          select: {
            id: true,
            attempts: true,
            order: {
              select: {
                id: true,
                orderNumber: true,
                status: true,
                customerName: true,
                customerPhone: true,
                totalPaise: true,
                notes: true,
                preferredPickupTime: true,
                whatsappNumberSnapshot: true,
                storefront: {
                  select: {
                    isActive: true,
                    whatsappVerifiedAt: true,
                    whatsappNumber: true,
                  },
                },
                items: {
                  select: {
                    titleSnapshot: true,
                    quantity: true,
                  },
                },
              },
            },
          },
        });
        if (!row) return null;

        return {
          notificationId: row.id,
          orderId: row.order.id,
          orderNumber: row.order.orderNumber,
          orderStatus: row.order.status,
          attempts: row.attempts,
          customerName: row.order.customerName,
          customerPhone: row.order.customerPhone,
          totalPaise: row.order.totalPaise ?? 0,
          notes: row.order.notes,
          preferredPickupTime: row.order.preferredPickupTime,
          items: row.order.items.map((item) => ({
            title: item.titleSnapshot,
            quantity: item.quantity,
          })),
          sellerWhatsappNumber: row.order.storefront.isActive &&
            row.order.storefront.whatsappVerifiedAt &&
            row.order.storefront.whatsappNumber === row.order.whatsappNumberSnapshot
              ? row.order.whatsappNumberSnapshot : null,
        };
      }),
    markNotificationSent: async ({
      attempts,
      notificationId,
      providerMessageId,
      notifiedAt,
    }) => {
      const affected = await prisma.$executeRaw`
        UPDATE "order_notifications"
        SET
          "status" = 'SENT'::"NotificationStatus",
          "providerMessageId" = COALESCE("providerMessageId", ${providerMessageId}),
          "notifiedAt" = COALESCE("notifiedAt", ${notifiedAt}),
          "nextRetryAt" = NULL,
          "lastError" = NULL,
          "updatedAt" = ${notifiedAt}
        WHERE "id" = ${notificationId}
          AND "status" = 'SENDING'::"NotificationStatus" AND "attempts" = ${attempts}
      `;
      return affected > 0;
    },
    markNotificationFailed: async ({
      attempts,
      notificationId,
      nextRetryAt,
      lastError,
    }) => {
      const res = await prisma.orderNotification.updateMany({
        where: {
          id: notificationId,
          attempts,
          status: "SENDING",
        },
        data: {
          status: "FAILED",
          nextRetryAt,
          lastError,
        },
      });
      return res.count > 0;
    },
  };
}

export function createPrismaTwilioWebhookDeps(options?: {
  authToken?: string;
  publicBaseUrl?: string;
}): TwilioWebhookDeps {
  return {
    twilioAuthToken: options?.authToken ?? process.env.TWILIO_AUTH_TOKEN,
    publicBaseUrl: options?.publicBaseUrl ?? process.env.PUBLIC_BASE_URL,
    findNotificationByProviderMessageId: (providerMessageId) =>
      prisma.orderNotification.findUnique({
        where: { providerMessageId },
        select: {
          id: true,
          status: true,
          attempts: true,
          notifiedAt: true,
        },
      }),
    applyWebhookStatusUpdate: async ({
      providerMessageId,
      notificationId,
      nextStatus,
      notifiedAt,
      nextRetryAt,
      lastError,
    }) => {
      let allowedCurrent: NotificationStatus[];
      switch (nextStatus) {
        case "DELIVERED":
          allowedCurrent = ["QUEUED", "SENDING", "FAILED", "SENT"];
          break;
        case "SENT":
          allowedCurrent = ["QUEUED", "SENDING"];
          break;
        case "FAILED":
          allowedCurrent = ["QUEUED", "SENDING", "SENT"];
          break;
        case "SENDING":
          allowedCurrent = ["QUEUED", "FAILED"];
          break;
        case "QUEUED":
          return false;
      }

      const res = await prisma.orderNotification.updateMany({
        where: {
          id: notificationId,
          providerMessageId,
          status: { in: allowedCurrent },
        },
        data: {
          status: nextStatus,
          ...(notifiedAt !== undefined ? { notifiedAt } : {}),
          ...(nextRetryAt !== undefined ? { nextRetryAt } : {}),
          ...(lastError !== undefined ? { lastError } : {}),
        },
      });
      return res.count > 0;
    },
  };
}

export function createPrismaInternalSweepDeps(options?: {
  sweepSecret?: string;
  publicBaseUrl?: string;
}): InternalSweepDeps {
  return {
    sweepSecret: options?.sweepSecret ?? process.env.SWEEP_SECRET,
    publicBaseUrl: options?.publicBaseUrl ?? process.env.PUBLIC_BASE_URL,
    sendWhatsAppMessage: sendOrderWhatsAppMessage,
    expirePendingOrders: async (now) => {
      const updateSpec = buildPendingExpiryUpdate(now);
      const res = await prisma.order.updateMany(updateSpec);
      return res.count;
    },
    // Existing WhatsApp history is read-only. Never replay historical alerts.
    claimDueNotificationsTx: async () => [],
    applySweepNotificationOutcomesTx: async () => 0,
  };
}

export function createPrismaBlockedCustomersDeps() {
  const findSellerStorefront = (userId: string) =>
    prisma.storefront.findUnique({
      where: { userId },
      select: { id: true, userId: true, isActive: true },
    });

  return {
    list: {
      getAuthUser: getAuthUserFromClerk,
      upsertUser: upsertUserFromAuth,
      findSellerStorefront,
      findBlockedCustomersByStorefront: (storefrontId) =>
        prisma.blockedCustomer.findMany({
          where: { storefrontId },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            storefrontId: true,
            customerId: true,
            customerPhone: true,
            reason: true,
            createdAt: true,
          },
        }),
    } satisfies ListBlockedCustomersDeps,

    block: {
      getAuthUser: getAuthUserFromClerk,
      upsertUser: upsertUserFromAuth,
      findSellerStorefront,
      runBlockTransaction: (fn) =>
        prisma.$transaction(async (tx) => {
          const adapter: BlockCustomerTx = {
            findOrderOnStorefront: (storefrontId, orderId) =>
              tx.order.findFirst({
                where: { id: orderId, storefrontId },
                select: { customerId: true, customerPhone: true },
              }),
            findUserById: (userId) =>
              tx.user.findUnique({
                where: { id: userId },
                select: { id: true, loginPhone: true },
              }),
            findLatestCustomerOrderPhone: async (storefrontId, customerId) => {
              const row = await tx.order.findFirst({
                where: { storefrontId, customerId },
                orderBy: { createdAt: "desc" },
                select: { customerPhone: true },
              });
              return row?.customerPhone ?? null;
            },
            findLatestOrderByPhoneOnStorefront: (storefrontId, customerPhone) =>
              tx.order.findFirst({
                where: { storefrontId, customerPhone },
                orderBy: { createdAt: "desc" },
                select: { customerId: true, customerPhone: true },
              }),
            findUserByLoginPhone: (customerPhone) =>
              tx.user.findFirst({
                where: { loginPhone: customerPhone },
                orderBy: { createdAt: "desc" },
                select: { id: true, loginPhone: true },
              }),
            upsertBlockedCustomer: async ({
              storefrontId,
              customerId,
              customerPhone,
              reason,
            }) => {
              await tx.$executeRaw`SELECT id FROM "storefronts" WHERE id = ${storefrontId} FOR UPDATE`;
              return tx.blockedCustomer.upsert({
                where: {
                  storefrontId_customerId: { storefrontId, customerId },
                },
                create: {
                  storefrontId,
                  customerId,
                  customerPhone,
                  reason,
                },
                update: {
                  customerPhone,
                  reason,
                },
                select: {
                  id: true,
                  storefrontId: true,
                  customerId: true,
                  customerPhone: true,
                  reason: true,
                  createdAt: true,
                },
              });
            },
            autoCancelPendingOrders: async ({
              storefrontId,
              customerId,
              now,
              cancelReason,
            }) => {
              const matchingOrders = await tx.order.findMany({
                where: {
                  storefrontId,
                  status: "PENDING",
                  customerId,
                },
                select: { id: true },
              });
              const orderIds = matchingOrders.map((o) => o.id);
              if (orderIds.length === 0) return [];

              await tx.order.updateMany({
                where: {
                  id: { in: orderIds },
                  status: "PENDING",
                },
                data: {
                  status: "CANCELLED",
                  cancelledBy: "SELLER",
                  cancelledAt: now,
                  cancelReason,
                },
              });
              return orderIds;
            },
          };
          return fn(adapter);
        }),
    } satisfies BlockCustomerDeps,

    unblock: {
      getAuthUser: getAuthUserFromClerk,
      upsertUser: upsertUserFromAuth,
      findSellerStorefront,
      deleteBlockedCustomer: async (storefrontId, blockedCustomerId) => {
        const res = await prisma.blockedCustomer.deleteMany({
          where: {
            id: blockedCustomerId,
            storefrontId,
          },
        });
        return res.count > 0;
      },
    } satisfies UnblockCustomerDeps,
  };
}
