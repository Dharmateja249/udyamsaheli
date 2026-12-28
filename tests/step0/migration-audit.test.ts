import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = path.resolve(__dirname, "../..");
const migrationSql = fs.readFileSync(
  path.join(rootDir, "prisma/migrations/20261211000000_init/migration.sql"),
  "utf8"
);
const schemaPrisma = fs.readFileSync(
  path.join(rootDir, "prisma/schema.prisma"),
  "utf8"
);

describe("Step 0 Schema & Migration Structural Audit", () => {
  it("creates a private quarantine bucket", () => {
    const setup = fs.readFileSync(path.join(rootDir, "prisma/sql/supabase_setup.sql"), "utf8");
    expect(setup).toMatch(/quarantine.*false/);
    expect(setup).toContain("ON CONFLICT (id) DO UPDATE SET public = false");
  });

  it("applies order safety changes with private payment records and a restricted backfill", () => {
    const sql = fs.readFileSync(
      path.join(rootDir, "prisma/migrations/20261223000000_order_safety/migration.sql"), "utf8"
    );
    expect(sql).toContain('ALTER TABLE "payment_events" ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('REVOKE ALL ON "payment_events" FROM anon;');
    expect(sql).toContain('REVOKE ALL ON "payment_events" FROM authenticated;');
    expect(sql).toContain("o.status IN ('PENDING', 'ACCEPTED', 'READY', 'QUOTED')");
    expect(sql).toContain('WHERE "isHidden"');
    expect(sql.trim().endsWith("COMMIT;")).toBe(true);
  });

  it("enables RLS in migration.sql for every CREATE TABLE plus _prisma_migrations", () => {
    const createdTables = [...migrationSql.matchAll(/CREATE TABLE "([^"]+)"/g)].map(
      (m) => m[1]
    );
    expect(createdTables.length).toBe(10);

    for (const table of createdTables) {
      expect(migrationSql).toContain(
        `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`
      );
    }
    expect(migrationSql).toContain(
      `ALTER TABLE IF EXISTS "_prisma_migrations" ENABLE ROW LEVEL SECURITY;`
    );
  });

  it("includes NULL-safe CHECK constraints on both storefronts and orders", () => {
    expect(migrationSql).toContain(`"chk_storefronts_advance_percent"`);
    expect(migrationSql).toContain(`"chk_storefronts_accepting_orders_verified"`);
    expect(migrationSql).toContain(`"chk_storefronts_whatsapp_pair"`);
    expect(migrationSql).toContain(`"chk_storefronts_upi_required"`);
    expect(migrationSql).toContain(`"chk_orders_snapshot_advance_percent"`);
    expect(migrationSql).toContain(`"chk_orders_totals_present"`);
    expect(migrationSql).toContain(`"chk_orders_totals_null"`);
    expect(migrationSql).toContain(`"chk_orders_standard_rules"`);
    expect(migrationSql).toContain(`"chk_orders_bulk_details"`);
    expect(migrationSql).toContain(`"chk_orders_full_on_pickup_amounts"`);
    expect(migrationSql).toContain(`"chk_orders_full_upfront_amounts"`);
    expect(migrationSql).toContain(`"chk_orders_advance_percent_amounts"`);
    expect(migrationSql).toContain(`"chk_orders_cancelled_meta"`);
    expect(schemaPrisma).toMatch(/acceptingOrders\s+Boolean\s+@default\(false\)/);
  });

  it("uses index (not @unique) on users.loginPhone and drops lookupToken", () => {
    expect(schemaPrisma).not.toMatch(/loginPhone\s+String\?\s+@unique/);
    expect(schemaPrisma).toContain("@@index([loginPhone])");
    expect(schemaPrisma).not.toContain("lookupToken");
  });

  it("scopes order idempotency to customerId and indexes distinct completedCount query", () => {
    expect(schemaPrisma).toContain("@@unique([customerId, idempotencyKey])");
    expect(schemaPrisma).toContain("@@index([storefrontId, status, customerId])");
  });
});
