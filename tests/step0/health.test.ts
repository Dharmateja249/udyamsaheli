import { describe, expect, it } from "vitest";
import { createHealthHandler } from "@/app/api/v1/health/handler";

describe("GET /api/v1/health", () => {
  it("returns 200 with ok=true when DB ping succeeds", async () => {
    const handler = createHealthHandler({
      pingDb: async () => true,
    });
    const res = await handler();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      service: "udyamsaheli",
      db: "ok",
    });
  });

  it("returns 503 when DB ping fails", async () => {
    const handler = createHealthHandler({
      pingDb: async () => {
        throw new Error("Connection refused");
      },
    });
    const res = await handler();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.db).toBe("error");
  });
});
