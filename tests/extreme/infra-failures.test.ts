import { Webhook } from "svix";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_CONFIG } from "@/lib/domain";
import { createHealthHandler } from "@/app/api/v1/health/handler";
import { createMeHandler } from "@/app/api/v1/me/handler";
import { createProductHandler } from "@/app/api/v1/products/handler";
import { createStorefrontMeHandler } from "@/app/api/v1/storefronts/me/handler";
import { createWhatsAppSendHandler } from "@/app/api/v1/storefronts/me/whatsapp/handler";
import { createUploadImageHandler } from "@/app/api/v1/uploads/image/handler";
import { createClerkWebhookHandler } from "@/app/api/v1/webhooks/clerk/handler";

const storageMocks = vi.hoisted(() => ({
  removeMock: vi.fn(),
  listMock: vi.fn(),
  uploadMock: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    storage: {
      from: () => ({
        remove: storageMocks.removeMock,
        list: storageMocks.listMock,
        upload: storageMocks.uploadMock,
      }),
    },
  }),
}));

import {
  removeFromSupabaseStorage,
  storageObjectExists,
} from "@/lib/storage";
import { sendTwilioWhatsAppMessage } from "@/lib/whatsapp";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Dimension 3: External Dependency & Infrastructure Failures (Implemented Code)", () => {
  it("returns structured 503 JSON across health and all Slice 1a handlers when DB/Storage/Twilio fail", async () => {
    const healthHandler = createHealthHandler({
      pingDb: async () => {
        throw new Error("ECONNREFUSED: pool exhausted");
      },
    });
    const healthRes = await healthHandler();
    expect(healthRes.status).toBe(503);
    expect(await healthRes.json()).toEqual({
      ok: false,
      service: "udyamsaheli",
      db: "error",
    });

    const dbError = new Error("PrismaClientKnownRequestError: P1001 Can't reach database server");

    const meHandler = createMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUserAndLoadStorefront: async () => {
        throw dbError;
      },
    });
    expect((await meHandler()).status).toBe(503);

    const sfHandler = createStorefrontMeHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: async () => {
        throw dbError;
      },
      getStorefrontByUserId: vi.fn(),
      saveStorefront: vi.fn(),
      revalidateStore: vi.fn(),
    });
    const sfRes = await sfHandler(
      new Request("http://localhost/api/v1/storefronts/me", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Meera Rasoi",
          category: "FOOD_SPICES",
          locationVisibility: "HOME_BASED",
          locality: "Jaipur",
          pincode: "302017",
          fullAddress: "House 12, Road 3",
        }),
      })
    );
    expect(sfRes.status).toBe(503);

    const prodHandler = createProductHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      getSellerStorefront: async () => {
        throw dbError;
      },
      countActiveProducts: vi.fn(),
      storageObjectExists: vi.fn(),
      insertProduct: vi.fn(),
      revalidateStore: vi.fn(),
    });
    const prodRes = await prodHandler(
      new Request("http://localhost/api/v1/products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Pickle", pricePaise: 15000 }),
      })
    );
    expect(prodRes.status).toBe(503);

    const sharp = (await import("sharp")).default;
    const validPng = await sharp({
      create: { width: 10, height: 10, channels: 3, background: { r: 200, g: 100, b: 50 } },
    })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append("purpose", "product");
    form.append("file", new File([new Uint8Array(validPng)], "p.png", { type: "image/png" }));

    const uploadHandler = createUploadImageHandler({
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      upsertUser: async () => ({ id: "u_1" }),
      uploadToStorage: async () => {
        throw new Error("Storage upload failed: 502 Bad Gateway");
      },
    });
    const upRes = await uploadHandler(
      new Request("http://localhost/api/v1/uploads/image", {
        method: "POST",
        body: form,
      })
    );
    expect(upRes.status).toBe(503);

    const waSendHandler = createWhatsAppSendHandler({
      hmacSecret: "secret-32-bytes-long-for-test-only",
      getAuthUser: async () => ({
        clerkUserId: "clk_1",
        name: "Meera",
        verifiedPhone: "+919876543210",
      }),
      getStorefrontByClerkId: async () => ({ id: "sf_1", whatsappNumber: null }),
      consumeSendQuota: async () => true,
      storePendingCode: vi.fn().mockResolvedValue(undefined),
      sendWhatsAppCode: async () => {
        throw new Error("Twilio network timeout");
      },
    });
    const waRes = await waSendHandler(
      new Request("http://localhost/api/v1/storefronts/me/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ whatsappNumber: "9876543210" }),
      })
    );
    expect(waRes.status).toBe(503);
  });

  it("passes AbortSignal.timeout in sendTwilioWhatsAppMessage, classifies 63016, and redacts dev OTP logs", async () => {
    delete process.env.TWILIO_ACCOUNT_SID;
    vi.stubEnv("TWILIO_API_KEY_SID", "");
    vi.stubEnv("TWILIO_API_KEY_SECRET", "");
    vi.stubEnv("TWILIO_ALLOW_SANDBOX_BODY", "false");
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_WHATSAPP_FROM;
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";

    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const devRes = await sendTwilioWhatsAppMessage({
      toPhoneE164: "+919876543210",
      body: "Code: 123456",
    });
    expect(devRes.providerMessageId).toMatch(/^dev_/);
    expect(infoSpy).toHaveBeenCalledWith(expect.not.stringContaining("123456"));

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    await expect(
      sendTwilioWhatsAppMessage({
        toPhoneE164: "+919876543210",
        body: "Code: 123456",
      })
    ).rejects.toThrow("Twilio WhatsApp credentials are missing");

    process.env.TWILIO_ACCOUNT_SID = "AC_test";
    process.env.TWILIO_AUTH_TOKEN = "token_test";
    process.env.TWILIO_WHATSAPP_FROM = "+14155238886";
    vi.stubEnv("TWILIO_ORDER_CONTENT_SID", "HX" + "a".repeat(32));
    process.env.PUBLIC_BASE_URL = "https://udyamsaheli.in";

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 63016,
          message: "Failed to send freeform message because you are outside the allowed window",
        }),
        { status: 400 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      sendTwilioWhatsAppMessage({
        toPhoneE164: "+919876543210",
        body: "New Order #0001",
        template: { kind: "order", orderId: "ord_1", details: {
          orderNumber: 1, customerName: "Asha", customerPhone: "+919876543210",
          items: [{ title: "Laddu", quantity: 2 }], totalPaise: 12550,
          preferredPickupTime: "5 PM", notes: "No\nnuts", dashboardUrl: "/seller/orders/ord_1",
        } },
      })
    ).rejects.toThrow(/Twilio API error \(400\).*63016/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, fetchInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const payload = new URLSearchParams(String(fetchInit.body));
    expect(payload.has("Body")).toBe(false);
    expect(JSON.parse(payload.get("ContentVariables")!)).toEqual({
      "1": "#0001", "2": "Asha", "3": "+919876543210", "4": "Laddu × 2",
      "5": "125.50", "6": "5 PM", "7": "No nuts", "8": "ord_1",
    });
    expect(fetchInit.signal).toBeInstanceOf(AbortSignal);
    expect(String(fetchInit.body)).toContain(
      encodeURIComponent("https://udyamsaheli.in/api/v1/webhooks/twilio-status")
    );
  });

  it("surfaces removeFromSupabaseStorage { error } and uses direct HEAD check in storageObjectExists", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_dummy";
    process.env.SUPABASE_STORAGE_BUCKET = "udyamsaheli-media";

    storageMocks.removeMock.mockResolvedValue({
      data: null,
      error: { message: "Storage service 503 unavailable" },
    });

    await expect(
      removeFromSupabaseStorage("sellers/abc/product/orphan.webp")
    ).rejects.toThrow(/Storage removal failed: Storage service 503 unavailable/);
    expect(storageMocks.removeMock).toHaveBeenCalledWith(["sellers/abc/product/orphan.webp"]);

    const headFetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", headFetch);

    const exists = await storageObjectExists("sellers/abc/product/img-6.webp");
    expect(exists).toBe(true);
    expect(headFetch).toHaveBeenCalledWith(
      "https://example.supabase.co/storage/v1/object/public/udyamsaheli-media/sellers/abc/product/img-6.webp",
      expect.objectContaining({ method: "HEAD" })
    );
  });

  it("rejects createClerkWebhookHandler payloads missing data.id with HTTP 400", async () => {
    const secret = "whsec_dGVzdC1zZWNyZXQtdWR5YW1zYWhlbGktMTIzNDU=";
    const upsertUser = vi.fn().mockResolvedValue(undefined);
    const handler = createClerkWebhookHandler({
      webhookSecret: secret,
      upsertUser,
      deactivateUser: vi.fn(),
    });

    const missingHdrRes = await handler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body: "{}",
      })
    );
    expect(missingHdrRes.status).toBe(400);

    const malformedBody = JSON.stringify({
      type: "user.created",
      data: { first_name: "Ghost" },
    });
    const wh = new Webhook(secret);
    const ts = new Date();
    const sig = wh.sign("msg_no_id", ts, malformedBody);

    const res = await handler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body: malformedBody,
        headers: {
          "svix-id": "msg_no_id",
          "svix-timestamp": String(Math.floor(ts.getTime() / 1000)),
          "svix-signature": sig,
        },
      })
    );
    expect(res.status).toBe(400);
    expect(upsertUser).not.toHaveBeenCalled();
  });
});

describe("Dimension 3: Slice 2a External Infra Simulations", () => {
  it("classifies Twilio 63016 sandbox window lapse as permanent FAILED while retrying 503/429 up to MAX_ATTEMPTS = 5", () => {
    const PERMANENT_TWILIO_CODES = new Set([63016, 63015, 21211, 21617]);

    function classifyTwilioFailure(err: { status: number; twilioCode?: number }) {
      if (err.twilioCode && PERMANENT_TWILIO_CODES.has(err.twilioCode)) {
        return { retryable: false, reason: `permanent_${err.twilioCode}` };
      }
      if (err.status === 429 || err.status >= 500) {
        return { retryable: true, reason: `transient_${err.status}` };
      }
      return { retryable: false, reason: `client_${err.status}` };
    }

    function nextNotificationState(
      attemptsSoFar: number,
      nowMs: number,
      err: { status: number; twilioCode?: number }
    ) {
      const nextAttempts = attemptsSoFar + 1;
      const classification = classifyTwilioFailure(err);
      if (!classification.retryable || nextAttempts >= NOTIFICATION_CONFIG.MAX_ATTEMPTS) {
        return {
          status: "FAILED" as const,
          attempts: nextAttempts,
          nextRetryAt: null,
          lastError: classification.reason,
        };
      }
      const backoffMs = Math.pow(2, nextAttempts) * 60_000;
      return {
        status: "FAILED" as const,
        attempts: nextAttempts,
        nextRetryAt: new Date(nowMs + backoffMs),
        lastError: classification.reason,
      };
    }

    const baseNow = Date.now();
    // 63016 Sandbox 24h opt-in lapse stops immediately at attempt 1 with nextRetryAt = null
    const lapse = nextNotificationState(0, baseNow, { status: 400, twilioCode: 63016 });
    expect(lapse.attempts).toBe(1);
    expect(lapse.nextRetryAt).toBeNull();
    expect(lapse.lastError).toBe("permanent_63016");

    // Transient 503 schedules retries until attempts === 5, then stops retrying
    let attempts = 0;
    let nextRetry: Date | null = new Date(baseNow);
    while (nextRetry !== null) {
      const res = nextNotificationState(attempts, baseNow, { status: 503 });
      attempts = res.attempts;
      nextRetry = res.nextRetryAt;
    }
    expect(attempts).toBe(NOTIFICATION_CONFIG.MAX_ATTEMPTS);
    expect(nextRetry).toBeNull();
  });

  it("simulates 2-phase sweep claim vs connection_limit=1 pool exhaustion and stale QUEUED (> 2 min) recovery", async () => {
    // Pool with connection_limit = 1
    let inUse = false;
    async function withDbConnection<T>(fn: () => Promise<T>): Promise<T> {
      if (inUse) {
        throw new Error("Timed out fetching a new connection from the connection pool (connection_limit=1)");
      }
      inUse = true;
      try {
        return await fn();
      } finally {
        inUse = false;
      }
    }

    // Anti-pattern: Twilio HTTP inside FOR UPDATE SKIP LOCKED transaction blocks concurrent checkout
    const antiPatternCheckout = (async () => {
      await new Promise((r) => setTimeout(r, 10));
      return withDbConnection(async () => "order_created");
    })();

    const antiPatternSweep = withDbConnection(async () => {
      // Simulates calling Twilio fetch() while holding the sole DB connection
      await new Promise((r) => setTimeout(r, 30));
      return "sweep_done";
    });

    const [sweepRes, checkoutRes] = await Promise.allSettled([
      antiPatternSweep,
      antiPatternCheckout,
    ]);
    expect(sweepRes.status).toBe("fulfilled");
    expect(checkoutRes.status).toBe("rejected");
    expect((checkoutRes as PromiseRejectedResult).reason.message).toContain("connection_limit=1");

    // 2-phase claim pattern + stale QUEUED (> 2 min) recovery
    const now = Date.now();
    const notifications = [
      {
        id: "n_fresh_queued",
        status: "QUEUED" as "QUEUED" | "SENDING" | "SENT" | "FAILED",
        createdAt: new Date(now - 30_000), // 30s old -> leave for after()
        nextRetryAt: null as Date | null,
        attempts: 0,
      },
      {
        id: "n_stale_queued",
        status: "QUEUED" as "QUEUED" | "SENDING" | "SENT" | "FAILED",
        createdAt: new Date(now - 3 * 60_000), // 3m old -> after() crashed; sweep must recover!
        nextRetryAt: null as Date | null,
        attempts: 0,
      },
    ];

    // Phase 1: short Tx claims eligible rows
    const claimedIds = await withDbConnection(async () => {
      const staleCutoff = now - 2 * 60_000;
      const due = notifications.filter(
        (n) =>
          (n.status === "QUEUED" && n.createdAt.getTime() <= staleCutoff) ||
          (n.status === "FAILED" &&
            n.nextRetryAt !== null &&
            n.nextRetryAt.getTime() <= now &&
            n.attempts < NOTIFICATION_CONFIG.MAX_ATTEMPTS)
      );
      for (const n of due) {
        n.status = "SENDING";
        n.attempts += 1;
      }
      return due.map((d) => d.id);
    });

    expect(claimedIds).toEqual(["n_stale_queued"]);

    // Concurrent checkout acquires connection cleanly while Twilio HTTP runs OUTSIDE DB tx!
    const concurrentCheckout = withDbConnection(async () => "order_created_cleanly");
    const twilioSend = new Promise<string>((resolve) =>
      setTimeout(() => resolve("SM_recovered"), 20)
    );

    const [co, sid] = await Promise.all([concurrentCheckout, twilioSend]);
    expect(co).toBe("order_created_cleanly");

    // Phase 2: short Tx records SENT
    await withDbConnection(async () => {
      const target = notifications.find((n) => n.id === "n_stale_queued")!;
      target.status = "SENT";
      expect(sid).toBe("SM_recovered");
    });

    expect(notifications[0].status).toBe("QUEUED"); // Fresh row untouched
    expect(notifications[1].status).toBe("SENT"); // Stale row recovered
    expect(notifications[1].attempts).toBe(1);
  });
});
