REVOKE ALL ON "seller_push_subscriptions" FROM PUBLIC;
CREATE TABLE "seller_push_jobs" (
  "orderId" TEXT NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE,
  "endpoint" TEXT NOT NULL REFERENCES "seller_push_subscriptions"("endpoint") ON DELETE CASCADE,
  "sessionId" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "due" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("orderId","endpoint")
);
ALTER TABLE "seller_push_jobs" ENABLE ROW LEVEL SECURITY;
CREATE INDEX "seller_push_jobs_due_idx" ON "seller_push_jobs" ("due");
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON seller_push_subscriptions, seller_push_jobs FROM %I', role_name);
    END IF;
  END LOOP;
END $$;
