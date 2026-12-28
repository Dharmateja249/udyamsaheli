import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAdminClerkId, parseAdminClerkIds } from "@/lib/admin";
import { notifyAdminOnReport } from "@/lib/report-notify";

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Slice 1b: Admin Allowlist, Offline Notification & Admin Route Security", () => {
  describe("1. parseAdminClerkIds & isAdminClerkId exact trimmed Set matching (D2-12)", () => {
    it("parses empty, whitespace-only, and comma-only values into an empty Set", () => {
      expect(parseAdminClerkIds(undefined).size).toBe(0);
      expect(parseAdminClerkIds("").size).toBe(0);
      expect(parseAdminClerkIds("   ").size).toBe(0);
      expect(parseAdminClerkIds(",,, , ").size).toBe(0);
    });

    it("trims whitespace and drops empty entries from CSV", () => {
      const ids = parseAdminClerkIds("user_123, user_456 , ,user_789 ");
      expect(Array.from(ids)).toEqual(["user_123", "user_456", "user_789"]);
    });

    it("rejects substring prefix/suffix spoofs and empty/null/whitespace Clerk IDs", () => {
      const raw = "user_123, user_456,, ,";
      expect(isAdminClerkId("user_12", raw)).toBe(false);
      expect(isAdminClerkId("ser_123", raw)).toBe(false);
      expect(isAdminClerkId("user_1234", raw)).toBe(false);
      expect(isAdminClerkId(null, raw)).toBe(false);
      expect(isAdminClerkId(undefined, raw)).toBe(false);
      expect(isAdminClerkId("", raw)).toBe(false);
      expect(isAdminClerkId("   ", raw)).toBe(false);
      expect(isAdminClerkId("user_123", raw)).toBe(true);
      expect(isAdminClerkId(" user_456 ", raw)).toBe(true);
    });

    it("fails closed when ADMIN_CLERK_IDS env var is unset or empty, and reads env dynamically", () => {
      vi.stubEnv("ADMIN_CLERK_IDS", "");
      expect(isAdminClerkId("user_123")).toBe(false);

      vi.stubEnv("ADMIN_CLERK_IDS", "clk_admin_1, clk_admin_2");
      expect(isAdminClerkId("clk_admin_1")).toBe(true);
      expect(isAdminClerkId("clk_admin_2")).toBe(true);
      expect(isAdminClerkId("clk_admin")).toBe(false);
    });
  });

  describe("2. notifyAdminOnReport offline resilience (D3-01)", () => {
    const sampleReport = {
      reportId: "rep_1",
      targetType: "STOREFRONT" as const,
      targetId: "sf_1",
      reason: "House number visible in work gallery photo",
      reporterId: "usr_1",
    };

    it("no-ops cleanly offline when webhook and email env vars are absent", async () => {
      vi.stubEnv("REPORT_NOTIFY_WEBHOOK_URL", "");
      vi.stubEnv("RESEND_API_KEY", "");
      vi.stubEnv("ADMIN_ALERT_EMAIL", "");

      const fetchSpy = vi.fn();
      await expect(
        notifyAdminOnReport(sampleReport, { fetchFn: fetchSpy as unknown as typeof fetch })
      ).resolves.toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("sends webhook POST with AbortSignal timeout and swallows HTTP/network failures", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const okFetch = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
      await expect(
        notifyAdminOnReport(sampleReport, {
          webhookUrl: "https://hooks.example.test/reports",
          fetchFn: okFetch as unknown as typeof fetch,
        })
      ).resolves.toBeUndefined();
      expect(okFetch).toHaveBeenCalledTimes(1);
      const init = okFetch.mock.calls[0]?.[1] as RequestInit;
      expect(init.method).toBe("POST");
      expect(init.signal).toBeInstanceOf(AbortSignal);

      const err500Fetch = vi.fn().mockResolvedValue(new Response(null, { status: 500 }));
      await expect(
        notifyAdminOnReport(sampleReport, {
          webhookUrl: "https://hooks.example.test/reports",
          fetchFn: err500Fetch as unknown as typeof fetch,
        })
      ).resolves.toBeUndefined();

      const rejectFetch = vi.fn().mockRejectedValue(new Error("Network offline"));
      await expect(
        notifyAdminOnReport(sampleReport, {
          webhookUrl: "https://hooks.example.test/reports",
          fetchFn: rejectFetch as unknown as typeof fetch,
        })
      ).resolves.toBeUndefined();

      expect(warnSpy).toHaveBeenCalled();
    });
  });

  describe("3. Static security audit for proxy protection & cacheComponents page boundary (D2-11)", () => {
    it("ensures src/proxy.ts does not bypass /admin, /api/v1/admin, or /api/v1/reports", () => {
      const proxySrc = readWorkspaceFile("src/proxy.ts");
      expect(proxySrc).toContain("isBypassedPublicRoute");
      expect(proxySrc).toContain("await auth.protect()");
      expect(proxySrc).not.toContain('"/admin');
      expect(proxySrc).not.toContain('"/api/v1/admin');
      expect(proxySrc).not.toContain('"/api/v1/reports');
    });

    it("ensures /admin/reports/page.tsx uses <Suspense> + await connection() without force-dynamic", () => {
      const pageSrc = readWorkspaceFile("src/app/admin/reports/page.tsx");
      expect(pageSrc).toContain("Suspense");
      expect(pageSrc).toContain("connection");
      expect(pageSrc).toContain("await connection()");
      expect(pageSrc).toContain("AdminReportsClient");
      expect(pageSrc).not.toContain("force-dynamic");
      expect(pageSrc).not.toContain("use cache");
    });
  });
});
