ALTER TABLE "users"
  ADD COLUMN "pendingWhatsappNumber" TEXT,
  ADD COLUMN "whatsappCodeHash" TEXT,
  ADD COLUMN "whatsappCodeExpiresAt" TIMESTAMP(3),
  ADD COLUMN "whatsappCodeAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "sellerWhatsappNumber" TEXT,
  ADD COLUMN "sellerVerifiedAt" TIMESTAMP(3);
