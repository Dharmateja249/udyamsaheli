import { describe, expect, it } from "vitest";
import {
  assertAuthBypassSafe,
  assertTestDatabaseUrl,
  listPublicEnvLeakViolations,
} from "@/lib/guards";

describe("Step 0 Security & Safety Guards", () => {
  describe("assertAuthBypassSafe", () => {
    it("throws if ALLOW_TEST_AUTH_BYPASS is enabled in production", () => {
      expect(() =>
        assertAuthBypassSafe({
          NODE_ENV: "production",
          ALLOW_TEST_AUTH_BYPASS: "true",
        })
      ).toThrow(/ALLOW_TEST_AUTH_BYPASS/);
    });

    it("allows test auth bypass only in test mode", () => {
      expect(() =>
        assertAuthBypassSafe({
          NODE_ENV: "test",
          ALLOW_TEST_AUTH_BYPASS: "true",
        })
      ).not.toThrow();
    });

    it("allows production when ALLOW_TEST_AUTH_BYPASS is unset or false", () => {
      expect(() =>
        assertAuthBypassSafe({
          NODE_ENV: "production",
        })
      ).not.toThrow();
    });
  });

  describe("assertTestDatabaseUrl", () => {
    it("rejects missing or non-test database URLs", () => {
      expect(() => assertTestDatabaseUrl(undefined)).toThrow();
      expect(() => assertTestDatabaseUrl("postgresql://user:test@localhost/production?tag=test")).toThrow();
      expect(() => assertTestDatabaseUrl("postgresql://testhost/contest")).toThrow();
      expect(() =>
        assertTestDatabaseUrl("postgresql://postgres:pw@db.prod.supabase.co:5432/postgres")
      ).toThrow(/test/i);
    });

    it("accepts explicit test database URLs", () => {
      expect(() =>
        assertTestDatabaseUrl("postgresql://postgres:pw@localhost:5432/udyamsaheli_test")
      ).not.toThrow();
      expect(() =>
        assertTestDatabaseUrl("postgresql://postgres:pw@db.testproj.supabase.co:5432/postgres_test")
      ).not.toThrow();
    });
  });

  describe("listPublicEnvLeakViolations", () => {
    it("flags any server secret accidentally placed under NEXT_PUBLIC_", () => {
      const violations = listPublicEnvLeakViolations({
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_123",
        NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY: "oops",
        NEXT_PUBLIC_SWEEP_SECRET: "oops",
      });
      expect(violations).toEqual([
        "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY",
        "NEXT_PUBLIC_SWEEP_SECRET",
      ]);
    });
  });
});
