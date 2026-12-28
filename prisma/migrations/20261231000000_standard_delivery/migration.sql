BEGIN;
ALTER TABLE "orders" DROP CONSTRAINT "chk_orders_standard_rules",
  ADD CONSTRAINT "chk_orders_standard_rules" CHECK (
    "orderType" <> 'STANDARD' OR (
      "totalPaise" IS NOT NULL AND (
        ("fulfillmentType" = 'PICKUP' AND "deliveryFeePaise" = 0
          AND "deliveryPincode" IS NULL AND "deliveryAddress" IS NULL)
        OR
        ("fulfillmentType" = 'DELIVERY' AND "deliveryAddress" IS NOT NULL
          AND length(btrim("deliveryAddress")) BETWEEN 5 AND 300
          AND "deliveryPincode" IS NOT NULL AND "deliveryPincode" ~ '^[1-9][0-9]{5}$'
          AND "deliveryFeePaise" >= 0 AND "deliveryFeePaise" < "totalPaise")
      )
    )
  );
COMMIT;
