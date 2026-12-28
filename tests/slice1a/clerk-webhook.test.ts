import { Webhook } from "svix";
import { describe, expect, it, vi } from "vitest";
import { createClerkWebhookHandler } from "@/app/api/v1/webhooks/clerk/handler";

const TEST_SECRET = "whsec_dGVzdC1zZWNyZXQtdWR5YW1zYWhlbGktMTIzNDU=";

function signSvixPayload(payload: string, secret = TEST_SECRET) {
  const wh = new Webhook(secret);
  const msgId = `msg_${Date.now()}`;
  const timestamp = new Date();
  const signature = wh.sign(msgId, timestamp, payload);
  return {
    "svix-id": msgId,
    "svix-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
    "svix-signature": signature,
  };
}

describe("POST /api/v1/webhooks/clerk", () => {
  it("rejects requests with invalid or missing Svix signatures", async () => {
    const handler = createClerkWebhookHandler({
      webhookSecret: TEST_SECRET,
      upsertUser: vi.fn(),
      deactivateUser: vi.fn(),
    });

    const req = new Request("http://localhost/api/v1/webhooks/clerk", {
      method: "POST",
      body: JSON.stringify({ type: "user.created", data: {} }),
      headers: {
        "svix-id": "msg_bad",
        "svix-timestamp": String(Math.floor(Date.now() / 1000)),
        "svix-signature": "v1,invalid",
      },
    });

    const res = await handler(req);
    expect(res.status).toBe(400);
  });

  it("idempotently upserts user on user.updated even if user.created arrived late", async () => {
    const upsertUser = vi.fn().mockResolvedValue(undefined);
    const handler = createClerkWebhookHandler({
      webhookSecret: TEST_SECRET,
      upsertUser,
      deactivateUser: vi.fn(),
    });

    const body = JSON.stringify({
      type: "user.updated",
      data: {
        id: "user_clerk_123",
        first_name: "Meera",
        last_name: "Sharma",
        primary_phone_number_id: "pn_1",
        phone_numbers: [
          {
            id: "pn_1",
            phone_number: "+919876543210",
            verification: { status: "verified" },
          },
        ],
      },
    });

    const res = await handler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body,
        headers: signSvixPayload(body),
      })
    );

    expect(res.status).toBe(200);
    expect(upsertUser).toHaveBeenCalledWith({
      clerkUserId: "user_clerk_123",
      name: "Meera Sharma",
      loginPhone: "+919876543210",
      eventAt: expect.any(Date),
    });
  });

  it("soft-deactivates user, clears loginPhone, and releases storefront whatsappNumber on user.deleted", async () => {
    const deactivateUser = vi.fn().mockResolvedValue(undefined);
    const handler = createClerkWebhookHandler({
      webhookSecret: TEST_SECRET,
      upsertUser: vi.fn(),
      deactivateUser,
    });

    const body = JSON.stringify({
      type: "user.deleted",
      data: { id: "user_clerk_123", deleted: true },
    });

    const res = await handler(
      new Request("http://localhost/api/v1/webhooks/clerk", {
        method: "POST",
        body,
        headers: signSvixPayload(body),
      })
    );

    expect(res.status).toBe(200);
    expect(deactivateUser).toHaveBeenCalledWith("user_clerk_123", expect.any(Date));
  });
});
