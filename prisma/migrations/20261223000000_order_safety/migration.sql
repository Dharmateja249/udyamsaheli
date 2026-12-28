BEGIN;

ALTER TABLE "orders"
  ADD COLUMN "fullAddressSnapshot" TEXT,
  ADD COLUMN "landmarkSnapshot" TEXT,
  ADD COLUMN "whatsappNumberSnapshot" TEXT,
  ADD COLUMN "upiIdSnapshot" TEXT;

-- Historical profile revisions were never stored. Freeze current details for open orders.
UPDATE "orders" o SET
  "fullAddressSnapshot" = s."fullAddress",
  "landmarkSnapshot" = s."landmark",
  "whatsappNumberSnapshot" = s."whatsappNumber",
  "upiIdSnapshot" = CASE WHEN o."paymentPolicySnapshot" <> 'FULL_ON_PICKUP' THEN s."upiId" END
FROM "storefronts" s
WHERE s.id = o."storefrontId" AND o.status IN ('PENDING', 'ACCEPTED', 'READY', 'QUOTED');

CREATE TABLE "payment_events" (
  "id" TEXT PRIMARY KEY,
  "orderId" TEXT NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sellerUserId" TEXT NOT NULL,
  "previous" "PaymentStatus" NOT NULL,
  "confirmed" "PaymentStatus" NOT NULL,
  "receivedPaise" INTEGER NOT NULL CHECK ("receivedPaise" >= 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "payment_events_orderId_createdAt_idx" ON "payment_events"("orderId", "createdAt");
ALTER TABLE "payment_events" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "payment_events" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "payment_events" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "work_photos" ADD COLUMN "mediaSyncPending" BOOLEAN NOT NULL DEFAULT false;
UPDATE "work_photos" SET "mediaSyncPending" = true WHERE "isHidden";
COMMIT;
