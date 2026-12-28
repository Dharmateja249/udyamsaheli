import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { assertTestDatabaseUrl } from "@/lib/guards";

const testDbUrl = process.env.TEST_DATABASE_URL;
const describeDb = testDbUrl ? describe : describe.skip;

describeDb("Step 0 PostgreSQL RLS & NULL-Safe CHECK Constraints", () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    assertTestDatabaseUrl(testDbUrl);
    prisma = new PrismaClient({
      datasources: { db: { url: testDbUrl } },
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
  });

  it("enables RLS on EVERY table in public schema (including _prisma_migrations & rate_limits)", async () => {
    const tables = await prisma.$queryRaw<
      Array<{ tablename: string; rowsecurity: boolean }>
    >`
      SELECT tablename, rowsecurity
      FROM pg_tables
      WHERE schemaname = 'public'
      ORDER BY tablename;
    `;

    expect(tables.map((t) => t.tablename)).toContain("payment_events");
    const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND (
        (table_name='orders' AND column_name IN ('fullAddressSnapshot','landmarkSnapshot','whatsappNumberSnapshot','upiIdSnapshot'))
        OR (table_name='work_photos' AND column_name='mediaSyncPending')
      )
    `;
    expect(columns).toHaveLength(5);
    expect(tables.length).toBeGreaterThanOrEqual(11);
    const unprotected = tables.filter((t) => !t.rowsecurity);
    expect(unprotected).toEqual([]);

    // Verify anon role (when present on Supabase) cannot read any table
    await prisma.$transaction(async (tx) => {
      const roles = await tx.$queryRaw<Array<{ rolname: string }>>`
        SELECT rolname FROM pg_roles WHERE rolname = 'anon'
      `;
      if (roles.length > 0) {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE anon`);
        await expect(tx.$queryRaw`SELECT id FROM "users" LIMIT 1`).rejects.toThrow();
      }
    });
  });

  it("rejects NULL-loophole & invalid CHECK constraints on storefronts and orders", async () => {
    const user = await prisma.user.create({
      data: { clerkUserId: `clk_test_${Date.now()}`, name: "Test Seller" },
    });

    try {
      // 1. ADVANCE_PERCENT with NULL advancePercent MUST fail
      await expect(
        prisma.$executeRaw`
          INSERT INTO "storefronts" ("id", "userId", "slug", "name", "locality", "pincode", "fullAddress", "paymentPolicy", "advancePercent", "updatedAt")
          VALUES ('sf_bad_1', ${user.id}, 'bad-1', 'Bad Shop', 'Jaipur', '302001', '123 Street', 'ADVANCE_PERCENT', NULL, NOW())
        `
      ).rejects.toThrow();

      // 2. ADVANCE_PERCENT with advancePercent = 0 or 100 MUST fail
      await expect(
        prisma.$executeRaw`
          INSERT INTO "storefronts" ("id", "userId", "slug", "name", "locality", "pincode", "fullAddress", "paymentPolicy", "advancePercent", "updatedAt")
          VALUES ('sf_bad_2', ${user.id}, 'bad-2', 'Bad Shop', 'Jaipur', '302001', '123 Street', 'ADVANCE_PERCENT', 100, NOW())
        `
      ).rejects.toThrow();

      // 3. FULL_ON_PICKUP with non-null advancePercent MUST fail
      await expect(
        prisma.$executeRaw`
          INSERT INTO "storefronts" ("id", "userId", "slug", "name", "locality", "pincode", "fullAddress", "paymentPolicy", "advancePercent", "updatedAt")
          VALUES ('sf_bad_3', ${user.id}, 'bad-3', 'Bad Shop', 'Jaipur', '302001', '123 Street', 'FULL_ON_PICKUP', 20, NOW())
        `
      ).rejects.toThrow();

      // 3b. acceptingOrders = true while whatsappVerifiedAt is NULL MUST fail
      await expect(
        prisma.$executeRaw`
          INSERT INTO "storefronts" ("id", "userId", "slug", "name", "locality", "pincode", "fullAddress", "acceptingOrders", "paymentPolicy", "updatedAt")
          VALUES ('sf_bad_4', ${user.id}, 'bad-4', 'Bad Shop', 'Jaipur', '302001', '123 Street', true, 'FULL_ON_PICKUP', NOW())
        `
      ).rejects.toThrow();

      // Create a valid storefront so we can test orders CHECK constraints
      const storefront = await prisma.storefront.create({
        data: {
          userId: user.id,
          slug: `valid-shop-${Date.now()}`,
          name: "Valid Shop",
          locality: "Jaipur",
          pincode: "302001",
          fullAddress: "123 Street",
          paymentPolicy: "FULL_ON_PICKUP",
        },
      });

      // 4. Non-null totalPaise with NULL upfrontPaise MUST fail
      await expect(
        prisma.$executeRaw`
          INSERT INTO "orders" ("id", "storefrontId", "customerId", "orderNumber", "idempotencyKey", "payloadHash", "customerName", "customerPhone", "paymentPolicySnapshot", "totalPaise", "upfrontPaise", "remainingPaise", "expiresAt", "updatedAt")
          VALUES ('ord_bad_1', ${storefront.id}, ${user.id}, 1, 'k1', 'h1', 'Buyer', '+919876543210', 'FULL_ON_PICKUP', 10000, NULL, 10000, NOW() + interval '1 day', NOW())
        `
      ).rejects.toThrow();

      // 4b. FULL_ON_PICKUP with upfrontPaise > 0 MUST fail
      await expect(
        prisma.$executeRaw`
          INSERT INTO "orders" ("id", "storefrontId", "customerId", "orderNumber", "idempotencyKey", "payloadHash", "customerName", "customerPhone", "paymentPolicySnapshot", "totalPaise", "upfrontPaise", "remainingPaise", "expiresAt", "updatedAt")
          VALUES ('ord_bad_1b', ${storefront.id}, ${user.id}, 11, 'k1b', 'h1b', 'Buyer', '+919876543210', 'FULL_ON_PICKUP', 10000, 5000, 5000, NOW() + interval '1 day', NOW())
        `
      ).rejects.toThrow();

      // A delivery without an address or service PIN must still fail.
      await expect(
        prisma.$executeRaw`
          INSERT INTO "orders" ("id", "storefrontId", "customerId", "orderNumber", "idempotencyKey", "payloadHash", "orderType", "fulfillmentType", "customerName", "customerPhone", "paymentPolicySnapshot", "totalPaise", "upfrontPaise", "remainingPaise", "expiresAt", "updatedAt")
          VALUES ('ord_bad_2', ${storefront.id}, ${user.id}, 2, 'k2', 'h2', 'STANDARD', 'DELIVERY', 'Buyer', '+919876543210', 'FULL_ON_PICKUP', 10000, 0, 10000, NOW() + interval '1 day', NOW())
        `
      ).rejects.toThrow();

      // Standard checkout must also accept a fully specified delivery.
      const delivery = await prisma.order.create({
        data: {
          storefrontId: storefront.id, customerId: user.id, orderNumber: 4,
          idempotencyKey: "valid-delivery", payloadHash: "delivery-hash",
          orderType: "STANDARD", fulfillmentType: "DELIVERY",
          deliveryAddress: "12 Example Road", deliveryPincode: "302001",
          deliveryFeePaise: 3000, customerName: "Buyer", customerPhone: "+919876543210",
          paymentPolicySnapshot: "FULL_ON_PICKUP", totalPaise: 21000,
          upfrontPaise: 0, remainingPaise: 21000, expiresAt: new Date(Date.now() + 86400000),
        },
        select: { id: true },
      });
      await prisma.order.delete({ where: { id: delivery.id } });

      // 6. BULK order without bulkDetails MUST fail
      await expect(
        prisma.$executeRaw`
          INSERT INTO "orders" ("id", "storefrontId", "customerId", "orderNumber", "idempotencyKey", "payloadHash", "orderType", "fulfillmentType", "customerName", "customerPhone", "paymentPolicySnapshot", "expiresAt", "updatedAt")
          VALUES ('ord_bad_3', ${storefront.id}, ${user.id}, 3, 'k3', 'h3', 'BULK', 'DELIVERY', 'Buyer', '+919876543210', 'FULL_ON_PICKUP', NOW() + interval '1 day', NOW())
        `
      ).rejects.toThrow();

      await prisma.storefront.delete({ where: { id: storefront.id } });
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
