-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "StoreCategory" AS ENUM ('FOOD_SPICES', 'BAKERY_SWEETS', 'CLOTHING_TEXTILES', 'HANDMADE_CRAFTS', 'HOME_DECOR', 'BEAUTY_WELLNESS', 'OTHER');

-- CreateEnum
CREATE TYPE "LocationVisibility" AS ENUM ('HOME_BASED', 'PUBLIC_SHOP');

-- CreateEnum
CREATE TYPE "PaymentPolicy" AS ENUM ('FULL_ON_PICKUP', 'ADVANCE_PERCENT', 'FULL_UPFRONT');

-- CreateEnum
CREATE TYPE "OrderType" AS ENUM ('STANDARD', 'BULK');

-- CreateEnum
CREATE TYPE "FulfillmentType" AS ENUM ('PICKUP', 'DELIVERY');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('UNPAID', 'ADVANCE_PAID', 'PAID');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'QUOTED', 'ACCEPTED', 'READY', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CancelledBy" AS ENUM ('CUSTOMER', 'SELLER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('WHATSAPP');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'FAILED');

-- CreateEnum
CREATE TYPE "ReportTargetType" AS ENUM ('STOREFRONT', 'USER');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "clerkUserId" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "loginPhone" TEXT,
    "lastClerkEventAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "storefronts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "StoreCategory" NOT NULL DEFAULT 'OTHER',
    "locationVisibility" "LocationVisibility" NOT NULL DEFAULT 'HOME_BASED',
    "locality" TEXT NOT NULL,
    "landmark" TEXT NOT NULL DEFAULT '',
    "pincode" TEXT NOT NULL,
    "fullAddress" TEXT NOT NULL,
    "whatsappNumber" TEXT,
    "whatsappVerifiedAt" TIMESTAMP(3),
    "pendingWhatsappNumber" TEXT,
    "whatsappCodeHash" TEXT,
    "whatsappCodeExpiresAt" TIMESTAMP(3),
    "whatsappCodeAttempts" INTEGER NOT NULL DEFAULT 0,
    "acceptingOrders" BOOLEAN NOT NULL DEFAULT false,
    "acceptsBulkOrders" BOOLEAN NOT NULL DEFAULT false,
    "bulkOrderNote" TEXT,
    "paymentPolicy" "PaymentPolicy" NOT NULL DEFAULT 'FULL_ON_PICKUP',
    "advancePercent" INTEGER,
    "upiId" TEXT,
    "fssaiNumber" TEXT,
    "coverImageKey" TEXT,
    "description" TEXT NOT NULL DEFAULT '',
    "orderCounter" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "storefronts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "storefrontId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "pricePaise" INTEGER NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'piece',
    "imageKey" TEXT,
    "inStock" BOOLEAN NOT NULL DEFAULT true,
    "isMadeToOrder" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_photos" (
    "id" TEXT NOT NULL,
    "storefrontId" TEXT NOT NULL,
    "imageKey" TEXT NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "isHidden" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "storefrontId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderNumber" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "orderType" "OrderType" NOT NULL DEFAULT 'STANDARD',
    "fulfillmentType" "FulfillmentType" NOT NULL DEFAULT 'PICKUP',
    "deliveryAddress" TEXT,
    "bulkDetails" TEXT,
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT NOT NULL,
    "preferredPickupTime" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "paymentPolicySnapshot" "PaymentPolicy" NOT NULL,
    "advancePercentSnapshot" INTEGER,
    "totalPaise" INTEGER,
    "upfrontPaise" INTEGER,
    "remainingPaise" INTEGER,
    "paymentStatus" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "quoteExpiresAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "readyAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" "CancelledBy",
    "cancelReason" TEXT,
    "refundNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "titleSnapshot" TEXT NOT NULL,
    "unitPricePaise" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_notifications" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL DEFAULT 'WHATSAPP',
    "providerMessageId" TEXT,
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "order_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blocked_customers" (
    "id" TEXT NOT NULL,
    "storefrontId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "customerPhone" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blocked_customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reports" (
    "id" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "targetType" "ReportTargetType" NOT NULL,
    "targetId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "ReportStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limits" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "windowStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_clerkUserId_key" ON "users"("clerkUserId");

-- CreateIndex
CREATE INDEX "users_loginPhone_idx" ON "users"("loginPhone");

-- CreateIndex
CREATE UNIQUE INDEX "storefronts_userId_key" ON "storefronts"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "storefronts_slug_key" ON "storefronts"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "storefronts_whatsappNumber_key" ON "storefronts"("whatsappNumber");

-- CreateIndex
CREATE INDEX "products_storefrontId_deletedAt_idx" ON "products"("storefrontId", "deletedAt");

-- CreateIndex
CREATE INDEX "work_photos_storefrontId_createdAt_idx" ON "work_photos"("storefrontId", "createdAt");

-- CreateIndex
CREATE INDEX "orders_storefrontId_status_createdAt_idx" ON "orders"("storefrontId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "orders_storefrontId_status_customerId_idx" ON "orders"("storefrontId", "status", "customerId");

-- CreateIndex
CREATE INDEX "orders_status_expiresAt_idx" ON "orders"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "orders_storefrontId_orderNumber_key" ON "orders"("storefrontId", "orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "orders_customerId_idempotencyKey_key" ON "orders"("customerId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "order_items_orderId_idx" ON "order_items"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "order_notifications_providerMessageId_key" ON "order_notifications"("providerMessageId");

-- CreateIndex
CREATE INDEX "order_notifications_orderId_idx" ON "order_notifications"("orderId");

-- CreateIndex
CREATE INDEX "order_notifications_status_nextRetryAt_idx" ON "order_notifications"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "blocked_customers_storefrontId_customerPhone_idx" ON "blocked_customers"("storefrontId", "customerPhone");

-- CreateIndex
CREATE UNIQUE INDEX "blocked_customers_storefrontId_customerId_key" ON "blocked_customers"("storefrontId", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "reports_reporterId_targetType_targetId_key" ON "reports"("reporterId", "targetType", "targetId");

-- AddForeignKey
ALTER TABLE "storefronts" ADD CONSTRAINT "storefronts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_storefrontId_fkey" FOREIGN KEY ("storefrontId") REFERENCES "storefronts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_photos" ADD CONSTRAINT "work_photos_storefrontId_fkey" FOREIGN KEY ("storefrontId") REFERENCES "storefronts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_storefrontId_fkey" FOREIGN KEY ("storefrontId") REFERENCES "storefronts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_notifications" ADD CONSTRAINT "order_notifications_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocked_customers" ADD CONSTRAINT "blocked_customers_storefrontId_fkey" FOREIGN KEY ("storefrontId") REFERENCES "storefronts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocked_customers" ADD CONSTRAINT "blocked_customers_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =========================================================================
-- NULL-safe CHECK constraints (Step 0)
-- =========================================================================
ALTER TABLE "storefronts"
  ADD CONSTRAINT "chk_storefronts_advance_percent"
  CHECK (("paymentPolicy" = 'ADVANCE_PERCENT') = COALESCE("advancePercent" BETWEEN 1 AND 99, false)),
  ADD CONSTRAINT "chk_storefronts_accepting_orders_verified"
  CHECK ("acceptingOrders" = false OR "whatsappVerifiedAt" IS NOT NULL),
  ADD CONSTRAINT "chk_storefronts_whatsapp_pair"
  CHECK (("whatsappNumber" IS NULL) = ("whatsappVerifiedAt" IS NULL)),
  ADD CONSTRAINT "chk_storefronts_upi_required"
  CHECK ("paymentPolicy" NOT IN ('ADVANCE_PERCENT', 'FULL_UPFRONT') OR ("upiId" IS NOT NULL AND btrim("upiId") <> ''));

ALTER TABLE "products"
  ADD CONSTRAINT "chk_products_price_min_rupee"
  CHECK ("pricePaise" >= 100);

ALTER TABLE "order_items"
  ADD CONSTRAINT "chk_order_items_quantity_positive"
  CHECK ("quantity" >= 1 AND "quantity" <= 50 AND "unitPricePaise" >= 0);

ALTER TABLE "orders"
  ADD CONSTRAINT "chk_orders_snapshot_advance_percent"
  CHECK (("paymentPolicySnapshot" = 'ADVANCE_PERCENT') = COALESCE("advancePercentSnapshot" BETWEEN 1 AND 99, false)),
  ADD CONSTRAINT "chk_orders_totals_present"
  CHECK ("totalPaise" IS NULL OR (
    "upfrontPaise" IS NOT NULL AND "remainingPaise" IS NOT NULL
    AND "upfrontPaise" BETWEEN 0 AND "totalPaise"
    AND "upfrontPaise" + "remainingPaise" = "totalPaise")),
  ADD CONSTRAINT "chk_orders_totals_null"
  CHECK ("totalPaise" IS NOT NULL OR ("upfrontPaise" IS NULL AND "remainingPaise" IS NULL)),
  ADD CONSTRAINT "chk_orders_full_on_pickup_amounts"
  CHECK ("totalPaise" IS NULL OR "paymentPolicySnapshot" <> 'FULL_ON_PICKUP' OR "upfrontPaise" = 0),
  ADD CONSTRAINT "chk_orders_full_upfront_amounts"
  CHECK ("totalPaise" IS NULL OR "paymentPolicySnapshot" <> 'FULL_UPFRONT' OR "remainingPaise" = 0),
  ADD CONSTRAINT "chk_orders_advance_percent_amounts"
  CHECK ("totalPaise" IS NULL OR "paymentPolicySnapshot" <> 'ADVANCE_PERCENT' OR "upfrontPaise" = FLOOR(("totalPaise"::bigint * "advancePercentSnapshot") / 100)),
  ADD CONSTRAINT "chk_orders_standard_rules"
  CHECK ("orderType" <> 'STANDARD' OR ("fulfillmentType" = 'PICKUP' AND "totalPaise" IS NOT NULL)),
  ADD CONSTRAINT "chk_orders_bulk_details"
  CHECK ("orderType" <> 'BULK' OR ("bulkDetails" IS NOT NULL AND btrim("bulkDetails") <> '')),
  ADD CONSTRAINT "chk_orders_cancelled_meta"
  CHECK ("status" <> 'CANCELLED' OR ("cancelledAt" IS NOT NULL AND "cancelledBy" IS NOT NULL));

-- =========================================================================
-- Row Level Security (RLS) on all public tables + _prisma_migrations
-- Revoke anon/authenticated grants + zero policies = complete Data API block.
-- =========================================================================
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "storefronts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "products" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "work_photos" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "order_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "order_notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "blocked_customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_limits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "_prisma_migrations" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated;
  END IF;
END
$$;
