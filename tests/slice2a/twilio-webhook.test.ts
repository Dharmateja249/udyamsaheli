import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NotificationStatus } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  createTwilioStatusWebhookHandler,
  parseFormUrlEncodedParams,
} from "@/app/api/v1/webhooks/twilio-status/handler";
import {
  NOTIFICATION_STATUS_RANK,
  classifyTwilioFailure,
  computeTwilioSignature,
  shouldTransitionNotificationStatus,
  verifyTwilioWebhookSignature,
  type TwilioWebhookDeps,
  type TwilioWebhookNotificationRecord,
} from "@/lib/orders-service";
import {
  PERMANENT_TWILIO_ERROR_CODES,
  TwilioDeliveryError,
} from "@/lib/whatsapp";

const ROOT = process.cwd();
const TEST_AUTH_TOKEN = "twilio-test-auth-token-32bytes-ok";
const TEST_BASE_URL = "https://udyamsaheli.in";

function signParams(
  params: Record<string, string>,
  options?: { baseUrl?: string; authToken?: string }
): string {
  const base = (options?.baseUrl ?? TEST_BASE_URL).replace(/\/+$/, "");
  const url = `${base}/api/v1/webhooks/twilio-status`;
  const sorted = Object.keys(params).sort();
  const data = sorted.reduce((acc, key) => acc + key + params[key], url);
  return createHmac("sha1", options?.authToken ?? TEST_AUTH_TOKEN)
    .update(data, "utf8")
    .digest("base64");
}

function makeWebhookHarness(options?: {
  twilioAuthToken?: string | undefined;
  publicBaseUrl?: string | undefined;
  initialRecord?: TwilioWebhookNotificationRecord | null;
  nowMs?: number;
}) {
  let record: TwilioWebhookNotificationRecord | null =
    options && "initialRecord" in options
      ? options.initialRecord ?? null
      : {
          id: "notif_1",
          status: "SENDING",
          attempts: 1,
          notifiedAt: null,
        };

  let lastUpdatePayload: {
    notificationId: string;
    nextStatus: NotificationStatus;
    notifiedAt?: Date;
    nextRetryAt?: Date | null;
    lastError?: string | null;
  } | null = null;

  const findNotificationMock = vi.fn(async (sid: string) =>
    record && sid === "SM123456" ? record : null
  );
  const applyUpdateMock = vi.fn(
    async (input: {
      notificationId: string;
      nextStatus: NotificationStatus;
      notifiedAt?: Date;
      nextRetryAt?: Date | null;
      lastError?: string | null;
    }) => {
      if (!record || record.id !== input.notificationId) return false;
      lastUpdatePayload = input;
      record = {
        ...record,
        status: input.nextStatus,
        notifiedAt: input.notifiedAt ?? record.notifiedAt,
      };
      return true;
    }
  );

  const deps: TwilioWebhookDeps = {
    twilioAuthToken:
      options && "twilioAuthToken" in options
        ? options.twilioAuthToken
        : TEST_AUTH_TOKEN,
    publicBaseUrl:
      options && "publicBaseUrl" in options
        ? options.publicBaseUrl
        : TEST_BASE_URL,
    findNotificationByProviderMessageId: findNotificationMock,
    applyWebhookStatusUpdate: applyUpdateMock,
    now: () => new Date(options?.nowMs ?? Date.UTC(2026, 5, 1, 10, 0, 0)),
  };

  return {
    handler: createTwilioStatusWebhookHandler(deps),
    findNotificationMock,
    applyUpdateMock,
    getRecord: () => record,
    getLastUpdatePayload: () => lastUpdatePayload,
  };
}

function makeFormRequest(
  params: Record<string, string>,
  signature?: string | null
) {
  const body = new URLSearchParams(params).toString();
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (signature !== undefined && signature !== null) {
    headers["x-twilio-signature"] = signature;
  }
  return new Request("http://localhost:3000/api/v1/webhooks/twilio-status", {
    method: "POST",
    headers,
    body,
  });
}

describe("Slice 2a — Twilio Status Webhook, Signature Verification & Monotonic Lattice", () => {
  describe("1. Fail-closed config & HMAC-SHA1 signature verification (D2-10)", () => {
    it("fails closed with 503 when TWILIO_AUTH_TOKEN or PUBLIC_BASE_URL is missing/blank", async () => {
      const missingToken = makeWebhookHarness({ twilioAuthToken: undefined });
      const res1 = await missingToken.handler(
        makeFormRequest(
          { MessageSid: "SM123456", MessageStatus: "delivered" },
          "any-sig"
        )
      );
      expect(res1.status).toBe(503);

      const blankBase = makeWebhookHarness({ publicBaseUrl: "   " });
      const res2 = await blankBase.handler(
        makeFormRequest(
          { MessageSid: "SM123456", MessageStatus: "delivered" },
          "any-sig"
        )
      );
      expect(res2.status).toBe(503);
      expect(missingToken.findNotificationMock).not.toHaveBeenCalled();
    });

    it("rejects missing, tampered, wrong-secret, or localhost-signed requests with 403", async () => {
      const h = makeWebhookHarness();
      const params = { MessageSid: "SM123456", MessageStatus: "delivered" };

      const noHeader = await h.handler(makeFormRequest(params, null));
      expect(noHeader.status).toBe(403);

      const wrongSecret = await h.handler(
        makeFormRequest(
          params,
          signParams(params, { authToken: "wrong-secret" })
        )
      );
      expect(wrongSecret.status).toBe(403);

      const localhostSigned = await h.handler(
        makeFormRequest(
          params,
          signParams(params, { baseUrl: "http://localhost:3000" })
        )
      );
      expect(localhostSigned.status).toBe(403);

      const validSig = signParams(params);
      const tampered = await h.handler(
        makeFormRequest(
          { MessageSid: "SM123456", MessageStatus: "failed" },
          validSig
        )
      );
      expect(tampered.status).toBe(403);
      expect(h.findNotificationMock).not.toHaveBeenCalled();
    });

    it("accepts valid signature even when PUBLIC_BASE_URL has trailing slashes", () => {
      const params = { MessageSid: "SM123456", MessageStatus: "sent" };
      const sig = signParams(params, { baseUrl: "https://udyamsaheli.in" });
      expect(computeTwilioSignature("https://udyamsaheli.in/api/v1/webhooks/twilio-status", params, TEST_AUTH_TOKEN)).toBe(sig);

      const check = verifyTwilioWebhookSignature({
        authToken: TEST_AUTH_TOKEN,
        publicBaseUrl: "https://udyamsaheli.in///",
        headerSignature: sig,
        formParams: params,
      });
      expect(check).toEqual({ ok: true });
    });

    it("parses form-urlencoded payloads safely without prototype pollution", async () => {
      const rawBody =
        "__proto__=polluted&constructor=evil&prototype=bad&MessageSid=SM123456&MessageStatus=delivered";
      const parsed = parseFormUrlEncodedParams(rawBody);
      expect(Object.getPrototypeOf(parsed)).toBeNull();
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(parsed.MessageSid).toBe("SM123456");

      const h = makeWebhookHarness({
        initialRecord: {
          id: "notif_1",
          status: "SENT",
          attempts: 1,
          notifiedAt: new Date("2026-06-01T09:59:00Z"),
        },
      });
      const sig = computeTwilioSignature(
        `${TEST_BASE_URL}/api/v1/webhooks/twilio-status`,
        parsed,
        TEST_AUTH_TOKEN
      );
      const res = await h.handler(
        new Request("http://localhost:3000/api/v1/webhooks/twilio-status", {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "x-twilio-signature": sig,
          },
          body: rawBody,
        })
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, updated: true });
    });
  });

  describe("2. Validation, unknown MessageSid 503 race guard & forward-only rank (D1-09)", () => {
    it("returns 400 on missing MessageSid/MessageStatus, 200 updated:false on unknown MessageStatus, and 503 on unknown MessageSid", async () => {
      const h = makeWebhookHarness({ initialRecord: null });

      const missingSid = { MessageStatus: "sent" };
      const res400 = await h.handler(
        makeFormRequest(missingSid, signParams(missingSid))
      );
      expect(res400.status).toBe(400);

      const unknownStatus = {
        MessageSid: "SM123456",
        MessageStatus: "mystery_state",
      };
      const resUnknownStatus = await h.handler(
        makeFormRequest(unknownStatus, signParams(unknownStatus))
      );
      expect(resUnknownStatus.status).toBe(200);
      expect(await resUnknownStatus.json()).toEqual({
        ok: true,
        updated: false,
      });

      const unknownSid = { MessageSid: "SM_NOT_FOUND", MessageStatus: "sent" };
      const res503 = await h.handler(
        makeFormRequest(unknownSid, signParams(unknownSid))
      );
      expect(res503.status).toBe(503);
    });

    it("enforces monotonic NOTIFICATION_STATUS_RANK and ignores backward/duplicate callbacks", async () => {
      expect(NOTIFICATION_STATUS_RANK).toEqual({
        QUEUED: 0,
        SENDING: 1,
        FAILED: 1,
        SENT: 2,
        DELIVERED: 3,
      });

      expect(shouldTransitionNotificationStatus("QUEUED", "SENT")).toBe(true);
      expect(shouldTransitionNotificationStatus("QUEUED", "DELIVERED")).toBe(
        true
      );
      expect(shouldTransitionNotificationStatus("SENDING", "FAILED")).toBe(true);
      expect(shouldTransitionNotificationStatus("FAILED", "SENDING")).toBe(true);
      expect(shouldTransitionNotificationStatus("SENT", "DELIVERED")).toBe(true);

      // Backward or duplicate transitions must be ignored
      expect(shouldTransitionNotificationStatus("SENT", "SENT")).toBe(false);
      expect(shouldTransitionNotificationStatus("DELIVERED", "SENT")).toBe(
        false
      );
      expect(shouldTransitionNotificationStatus("DELIVERED", "FAILED")).toBe(
        false
      );
      // Provider acceptance precedes a possible undelivered callback.
      expect(shouldTransitionNotificationStatus("SENT", "FAILED")).toBe(true);
      expect(shouldTransitionNotificationStatus("SENT", "SENDING")).toBe(false);
      expect(shouldTransitionNotificationStatus("FAILED", "QUEUED")).toBe(
        false
      );

      const h = makeWebhookHarness({
        initialRecord: {
          id: "notif_1",
          status: "DELIVERED",
          attempts: 1,
          notifiedAt: new Date("2026-06-01T09:50:00Z"),
        },
      });

      for (const staleStatus of ["queued", "sending", "sent", "failed"]) {
        const params = { MessageSid: "SM123456", MessageStatus: staleStatus };
        const res = await h.handler(makeFormRequest(params, signParams(params)));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true, updated: false });
      }
      expect(h.applyUpdateMock).not.toHaveBeenCalled();
    });
  });

  describe("3. Permanent vs transient Twilio error codes (D3-05) & static audit", () => {
    it("records an undelivered receipt after the provider accepted the message", async () => {
      const harness = makeWebhookHarness({
        initialRecord: { id: "notif_1", status: "SENT", attempts: 1, notifiedAt: new Date() },
      });
      const fields = { MessageSid: "SM123456", MessageStatus: "undelivered", ErrorCode: "63016" };
      const response = await harness.handler(makeFormRequest(fields, signParams(fields)));
      expect(await response.json()).toEqual({ ok: true, updated: true });
      expect(harness.getLastUpdatePayload()).toMatchObject({
        providerMessageId: "SM123456", nextStatus: "FAILED", nextRetryAt: null,
      });
      const stale = { MessageSid: "SM123456", MessageStatus: "sent" };
      const ignored = await harness.handler(makeFormRequest(stale, signParams(stale)));
      expect(await ignored.json()).toEqual({ ok: true, updated: false });
    });

    it("sets nextRetryAt: null for permanent codes (63016, 63015, 21211, 21617) and schedules retry for transient codes", async () => {
      for (const code of PERMANENT_TWILIO_ERROR_CODES) {
        const h = makeWebhookHarness({
          initialRecord: {
            id: "notif_1",
            status: "SENDING",
            attempts: 1,
            notifiedAt: null,
          },
        });
        const params = {
          MessageSid: "SM123456",
          MessageStatus: "failed",
          ErrorCode: String(code),
        };
        const res = await h.handler(makeFormRequest(params, signParams(params)));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true, updated: true });
        expect(h.getLastUpdatePayload()?.nextRetryAt).toBeNull();
        expect(h.getLastUpdatePayload()?.lastError).toBe(`permanent_${code}`);
      }

      const nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
      const transientHarness = makeWebhookHarness({
        initialRecord: {
          id: "notif_1",
          status: "SENDING",
          attempts: 2,
          notifiedAt: null,
        },
        nowMs,
      });
      const transientParams = {
        MessageSid: "SM123456",
        MessageStatus: "undelivered",
        ErrorCode: "30008",
      };
      const transientRes = await transientHarness.handler(
        makeFormRequest(transientParams, signParams(transientParams))
      );
      expect(transientRes.status).toBe(200);
      expect(transientHarness.getLastUpdatePayload()?.lastError).toBe(
        "webhook_30008"
      );
      expect(
        transientHarness.getLastUpdatePayload()?.nextRetryAt?.getTime()
      ).toBe(nowMs + 4 * 60_000);

      // At MAX_ATTEMPTS = 5, even transient error stops retrying
      const exhaustedHarness = makeWebhookHarness({
        initialRecord: {
          id: "notif_1",
          status: "SENDING",
          attempts: 5,
          notifiedAt: null,
        },
        nowMs,
      });
      const exRes = await exhaustedHarness.handler(
        makeFormRequest(transientParams, signParams(transientParams))
      );
      expect(exRes.status).toBe(200);
      expect(exhaustedHarness.getLastUpdatePayload()?.nextRetryAt).toBeNull();
    });

    it("classifies TwilioDeliveryError, HTTP 429/503 vs 400/404, and missing credentials", () => {
      expect(
        classifyTwilioFailure(new TwilioDeliveryError("63016", 63016))
      ).toMatchObject({
        retryable: false,
        isPermanent: true,
        reason: "permanent_63016",
      });
      expect(
        classifyTwilioFailure(new Error("Twilio API error (429): slow down"))
      ).toMatchObject({
        retryable: true,
        isPermanent: false,
        reason: "transient_429",
      });
      expect(
        classifyTwilioFailure(new Error("Twilio API error (400): bad request"))
      ).toMatchObject({
        retryable: false,
        isPermanent: true,
        reason: "client_400",
      });
      expect(
        classifyTwilioFailure(new Error("Twilio WhatsApp credentials are missing"))
      ).toMatchObject({
        retryable: false,
        isPermanent: true,
        reason: "missing_credentials",
      });
    });

    it("statically wires route.ts, proxy.ts webhook bypass, and forward-only updateMany", () => {
      const routeFile = fs.readFileSync(
        path.join(ROOT, "src/app/api/v1/webhooks/twilio-status/route.ts"),
        "utf8"
      );
      expect(routeFile).toContain("createPrismaTwilioWebhookDeps");

      const proxyFile = fs.readFileSync(
        path.join(ROOT, "src/proxy.ts"),
        "utf8"
      );
      expect(proxyFile).toContain("/api/v1/webhooks/(.*)");

      const ordersService = fs.readFileSync(
        path.join(ROOT, "src/lib/orders-service.ts"),
        "utf8"
      );
      expect(ordersService).toContain("status: { in: allowedCurrent }");
    });
  });
});
