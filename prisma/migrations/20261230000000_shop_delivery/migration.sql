BEGIN;
ALTER TABLE "storefronts"
  ADD COLUMN "pickupEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "deliveryFees" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "orders"
  ADD COLUMN "deliveryPincode" TEXT,
  ADD COLUMN "deliveryFeePaise" INTEGER NOT NULL DEFAULT 0;
COMMIT;
