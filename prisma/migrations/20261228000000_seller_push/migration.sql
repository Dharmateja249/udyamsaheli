CREATE TABLE "seller_push_subscriptions" (
  "endpoint" TEXT PRIMARY KEY,
  "storefrontId" TEXT NOT NULL REFERENCES "storefronts"("id") ON DELETE CASCADE,
  "sessionId" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "locale" TEXT NOT NULL DEFAULT 'en',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "seller_push_subscriptions_storefrontId_idx" ON "seller_push_subscriptions"("storefrontId");
ALTER TABLE "seller_push_subscriptions" ENABLE ROW LEVEL SECURITY;
