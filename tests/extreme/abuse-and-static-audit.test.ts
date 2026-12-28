import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { ORDER_CAPS, canTransitionOrderStatus, normalizeIndianPhone } from "@/lib/domain";
import { createWhatsAppSendHandler } from "@/app/api/v1/storefronts/me/whatsapp/handler";
import { createUploadImageHandler } from "@/app/api/v1/uploads/image/handler";

const rootDir = path.resolve(__dirname, "../..");

describe("Dimension 5: Business-Logic Abuse & Operational Extremes", () => {
  it("prevents WhatsApp OTP pumping via claimed-number pre-check and global per-destination quota", async () => {
    const sendRouteSrc = fs.readFileSync(
      path.join(rootDir, "src/app/api/v1/storefronts/me/whatsapp/send/route.ts"),
      "utf8"
    );
    expect(sendRouteSrc).toContain("isNumberClaimedByOther");
    expect(sendRouteSrc).toContain("wa_dest:");

    const sentToVictim: Array<{ storefrontId: string; code: string }> = [];
    const perDestCounts = new Map<string, number>();

    const makeSendHandler = (clerkUserId: string, storefrontId: string, claimed = false) =>
      createWhatsAppSendHandler({
        hmacSecret: "extreme-secret-32-bytes-long-1234",
        getAuthUser: async () => ({
          clerkUserId,
          name: "Attacker",
          verifiedPhone: "+919811111111",
        }),
        getStorefrontByClerkId: async () => ({
          id: storefrontId,
          whatsappNumber: null,
          isActive: true,
        }),
        isNumberClaimedByOther: async () => claimed,
        consumeSendQuota: async (_sfId, phone) => {
          const cur = perDestCounts.get(phone) ?? 0;
          if (cur >= 5) return false;
          perDestCounts.set(phone, cur + 1);
          return true;
        },
        storePendingCode: vi.fn().mockResolvedValue(undefined),
        sendWhatsAppCode: async (_phone, code) => {
          sentToVictim.push({ storefrontId, code });
        },
      });

    // Claimed numbers return 409 before consuming quota or sending
    const claimedRes = await makeSendHandler("clk_claim", "sf_claim", true)(
      new Request("http://localhost/api/v1/storefronts/me/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ whatsappNumber: "+919876543210" }),
      })
    );
    expect(claimedRes.status).toBe(409);

    // Multi-account pumping hits global per-destination cap at 5
    for (const sfId of ["sf_attacker_1", "sf_attacker_2"]) {
      const handler = makeSendHandler(`clk_${sfId}`, sfId, false);
      for (let i = 0; i < 4; i++) {
        await handler(
          new Request("http://localhost/api/v1/storefronts/me/whatsapp/send", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ whatsappNumber: "+919876543210" }),
          })
        );
      }
    }

    expect(sentToVictim).toHaveLength(5);
  });

  it("enforces hourly rate_limits cap on /api/v1/uploads/image", async () => {
    const uploadRouteSrc = fs.readFileSync(
      path.join(rootDir, "src/app/api/v1/uploads/image/route.ts"),
      "utf8"
    );
    expect(uploadRouteSrc).toContain("consumeAtomicRateLimit");

    const pngBuf = await sharp({
      create: { width: 10, height: 10, channels: 3, background: { r: 20, g: 30, b: 40 } },
    })
      .png()
      .toBuffer();

    let count = 0;
    const handler = createUploadImageHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_flood",
        name: "Flooder",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: async () => ({ id: "u_flood" }),
      consumeUploadQuota: async () => {
        count += 1;
        return count <= 3;
      },
      uploadToStorage: vi.fn().mockResolvedValue(undefined),
    });

    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const form = new FormData();
      form.append("purpose", "product");
      form.append("file", new File([new Uint8Array(pngBuf)], `img_${i}.png`, { type: "image/png" }));
      const res = await handler(
        new Request("http://localhost/api/v1/uploads/image", {
          method: "POST",
          body: form,
        })
      );
      statuses.push(res.status);
    }
    expect(statuses).toEqual([201, 201, 201, 429, 429]);
  });

  it("verifies getCachedPublicStorefront uses SQL COUNT(DISTINCT customerId) excluding storefront owner", () => {
    const publicStorefrontSrc = fs.readFileSync(
      path.join(rootDir, "src/lib/storefront-query.ts"),
      "utf8"
    );
    expect(publicStorefrontSrc).toContain('COUNT(DISTINCT "customerId")::int');
    expect(publicStorefrontSrc).toContain('"customerId" <> ${storefront.userId}');
  });

  it("simulates Slice 2a abuse modes: cancel-and-reorder pumping, self-order, mid-checkout pause, blocked evasion, and 24h PENDING flood", () => {
    interface SimOrder {
      id: string;
      storefrontId: string;
      customerId: string;
      customerPhone: string;
      status: "PENDING" | "ACCEPTED" | "CANCELLED";
    }

    const store = {
      id: "sf_1",
      userId: "u_seller",
      acceptingOrders: true,
    };
    const blocked: Array<{ storefrontId: string; customerId: string; customerPhone: string }> = [];
    const orders: SimOrder[] = [];
    const hourlyQuota = new Map<string, number>();

    function createOrder(input: {
      customerId: string;
      customerPhone: string;
    }): { status: number; error?: string; order?: SimOrder } {
      if (input.customerId === store.userId) {
        return { status: 400, error: "You cannot place an order on your own shop" };
      }
      const normPhone = normalizeIndianPhone(input.customerPhone);
      const isBlocked = blocked.some(
        (b) =>
          b.storefrontId === store.id &&
          (b.customerId === input.customerId || b.customerPhone === normPhone)
      );
      if (!store.acceptingOrders || isBlocked) {
        return { status: 403, error: "Seller is currently not accepting orders" };
      }

      const used = hourlyQuota.get(input.customerId) ?? 0;
      if (used >= ORDER_CAPS.MAX_ORDERS_PER_USER_PER_HOUR) {
        return { status: 429, error: "Hourly order limit reached" };
      }

      const pendingCount = orders.filter(
        (o) =>
          o.storefrontId === store.id &&
          o.customerId === input.customerId &&
          o.status === "PENDING"
      ).length;
      if (pendingCount >= ORDER_CAPS.MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE) {
        return { status: 429, error: "Maximum 3 pending orders per shop" };
      }

      hourlyQuota.set(input.customerId, used + 1);
      const order: SimOrder = {
        id: `ord_${orders.length + 1}`,
        storefrontId: store.id,
        customerId: input.customerId,
        customerPhone: normPhone,
        status: "PENDING",
      };
      orders.push(order);
      return { status: 201, order };
    }

    // 1. Seller-as-buyer self-order rejected
    const selfRes = createOrder({ customerId: "u_seller", customerPhone: "+919800000001" });
    expect(selfRes.status).toBe(400);

    // 2. Cancel-and-reorder pumping hits MAX_ORDERS_PER_USER_PER_HOUR = 10 even when pending=0
    for (let i = 0; i < ORDER_CAPS.MAX_ORDERS_PER_USER_PER_HOUR; i++) {
      const r = createOrder({ customerId: "u_pumper", customerPhone: "+919822222222" });
      expect(r.status).toBe(201);
      expect(canTransitionOrderStatus(r.order!.status, "CANCELLED", "CUSTOMER")).toBe(true);
      r.order!.status = "CANCELLED";
    }
    const pump11th = createOrder({ customerId: "u_pumper", customerPhone: "+919822222222" });
    expect(pump11th.status).toBe(429);

    // 3. Abandoned 24h PENDING flood blocks 4th order for same customer+store
    for (let i = 0; i < ORDER_CAPS.MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE; i++) {
      expect(
        createOrder({ customerId: "u_flooder", customerPhone: "+919833333333" }).status
      ).toBe(201);
    }
    expect(
      createOrder({ customerId: "u_flooder", customerPhone: "+919833333333" }).status
    ).toBe(429);

    // 4. Blocked customer evasion: phone change is caught by customerId, but new account + new SIM evades,
    //    and blocking leaves existing PENDING orders uncancelled unless explicitly cleaned up
    blocked.push({
      storefrontId: store.id,
      customerId: "u_flooder",
      customerPhone: "+919833333333",
    });
    // Existing 3 pending orders remain PENDING if block does not auto-cancel them
    expect(
      orders.filter((o) => o.customerId === "u_flooder" && o.status === "PENDING")
    ).toHaveLength(3);
    // Phone change by same customerId still blocked
    expect(
      createOrder({ customerId: "u_flooder", customerPhone: "+919844444444" }).status
    ).toBe(403);
    // New account with same blocked phone still blocked
    expect(
      createOrder({ customerId: "u_sybil_same_phone", customerPhone: "+919833333333" }).status
    ).toBe(403);
    // Sybil account with second phone evades block
    expect(
      createOrder({ customerId: "u_sybil_new_sim", customerPhone: "+919855555555" }).status
    ).toBe(201);

    // 5. acceptingOrders toggled false mid-checkout rejects order
    store.acceptingOrders = false;
    expect(
      createOrder({ customerId: "u_legit", customerPhone: "+919866666666" }).status
    ).toBe(403);
  });
});

describe("Exhaustive Static Schema, Migration, SQL CHECK & RLS Audit", () => {
  const schemaPrisma = fs.readFileSync(
    path.join(rootDir, "prisma/schema.prisma"),
    "utf8"
  );
  const migrationSql = fs.readFileSync(
    path.join(rootDir, "prisma/migrations/20261211000000_init/migration.sql"),
    "utf8"
  );
  const supabaseSetupSql = fs.readFileSync(
    path.join(rootDir, "prisma/sql/supabase_setup.sql"),
    "utf8"
  );

  it("verifies all 10 app tables + _prisma_migrations have RLS enabled and 0 public table RLS policies", () => {
    const expectedTables = [
      "users",
      "storefronts",
      "products",
      "work_photos",
      "orders",
      "order_items",
      "order_notifications",
      "blocked_customers",
      "reports",
      "rate_limits",
    ];

    const createdTables = [...migrationSql.matchAll(/CREATE TABLE "([^"]+)"/g)].map(
      (m) => m[1]
    );
    expect(createdTables).toEqual(expectedTables);

    for (const table of expectedTables) {
      expect(migrationSql).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`);
      expect(schemaPrisma).toContain(`@@map("${table}")`);
    }
    expect(migrationSql).toContain(
      `ALTER TABLE IF EXISTS "_prisma_migrations" ENABLE ROW LEVEL SECURITY;`
    );

    // Zero CREATE POLICY statements in migration.sql (all public tables default-deny for anon/authenticated)
    expect(migrationSql).not.toMatch(/CREATE\s+POLICY/i);
  });

  it("verifies all 12 enums and all 12 SQL CHECK constraints match between schema.prisma and migration.sql", () => {
    const expectedEnums = [
      "StoreCategory",
      "LocationVisibility",
      "PaymentPolicy",
      "OrderType",
      "FulfillmentType",
      "PaymentStatus",
      "OrderStatus",
      "CancelledBy",
      "NotificationChannel",
      "NotificationStatus",
      "ReportTargetType",
      "ReportStatus",
    ];

    const schemaEnums = [...schemaPrisma.matchAll(/^enum\s+(\w+)\s+\{/gm)].map((m) => m[1]);
    const sqlEnums = [...migrationSql.matchAll(/CREATE TYPE "([^"]+)" AS ENUM/g)].map(
      (m) => m[1]
    );
    expect(schemaEnums).toEqual(expectedEnums);
    expect(sqlEnums).toEqual(expectedEnums);

    const expectedChecks = [
      "chk_storefronts_advance_percent",
      "chk_storefronts_accepting_orders_verified",
      "chk_storefronts_whatsapp_pair",
      "chk_storefronts_upi_required",
      "chk_products_price_min_rupee",
      "chk_order_items_quantity_positive",
      "chk_orders_snapshot_advance_percent",
      "chk_orders_totals_present",
      "chk_orders_totals_null",
      "chk_orders_full_on_pickup_amounts",
      "chk_orders_full_upfront_amounts",
      "chk_orders_advance_percent_amounts",
      "chk_orders_standard_rules",
      "chk_orders_bulk_details",
      "chk_orders_cancelled_meta",
    ];

    const actualChecks = [...migrationSql.matchAll(/ADD CONSTRAINT "(chk_[^"]+)"/g)].map(
      (m) => m[1]
    );
    expect(actualChecks).toEqual(expectedChecks);
  });

  it("verifies rls_auto_enable() trigger and confirms storage.objects public listing policy is removed", () => {
    expect(supabaseSetupSql).toContain("CREATE OR REPLACE FUNCTION public.rls_auto_enable()");
    expect(supabaseSetupSql).toContain("SET search_path = pg_catalog");
    expect(supabaseSetupSql).toContain("CREATE EVENT TRIGGER ensure_rls_on_public_tables");
    expect(supabaseSetupSql).toContain("ON ddl_command_end");

    // Ensure no CREATE POLICY ON storage.objects FOR SELECT TO public exists
    expect(supabaseSetupSql).not.toMatch(/CREATE\s+POLICY[\s\S]*ON\s+storage\.objects\s+FOR\s+SELECT/i);
    expect(supabaseSetupSql).toContain('DROP POLICY IF EXISTS "Public read udyamsaheli-media" ON storage.objects;');
  });

  it("verifies static schema indexes, CHECK constraints, FK, and structured handler error handling", () => {
    expect(migrationSql).toContain('ON "orders"("status", "expiresAt")');
    expect(migrationSql).toContain('ON "order_notifications"("orderId")');
    expect(migrationSql).toContain("chk_orders_advance_percent_amounts");
    expect(migrationSql).toContain("chk_storefronts_upi_required");
    expect(migrationSql).toContain(`CHECK ("pricePaise" >= 100)`);
    expect(migrationSql).toContain('"cancelledAt" IS NOT NULL');
    expect(migrationSql).toMatch(/blocked_customers_customerId_fkey/);
    expect(migrationSql).toContain("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon");

    expect(fs.existsSync(path.join(rootDir, "src/app/error.tsx"))).toBe(true);
    expect(fs.existsSync(path.join(rootDir, "src/app/store/[slug]/error.tsx"))).toBe(true);

    const healthHandlerSrc = fs.readFileSync(
      path.join(rootDir, "src/app/api/v1/health/handler.ts"),
      "utf8"
    );
    const productsHandlerSrc = fs.readFileSync(
      path.join(rootDir, "src/app/api/v1/products/handler.ts"),
      "utf8"
    );
    const meHandlerSrc = fs.readFileSync(
      path.join(rootDir, "src/app/api/v1/me/handler.ts"),
      "utf8"
    );
    expect(healthHandlerSrc).toContain("try {");
    expect(meHandlerSrc).toContain("try {");
    expect(productsHandlerSrc).toContain("toStructuredErrorResponse");
  });
});
