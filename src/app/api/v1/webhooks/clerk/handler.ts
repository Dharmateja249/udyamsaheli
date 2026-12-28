import { NextResponse } from "next/server";
import { Webhook } from "svix";
import { normalizeIndianPhone } from "@/lib/domain";
import { toStructuredErrorResponse } from "@/lib/http";

interface ClerkWebhookUserData {
  id?: string;
  first_name?: string | null;
  last_name?: string | null;
  updated_at?: number | null;
  primary_phone_number_id?: string | null;
  phone_numbers?: Array<{
    id: string;
    phone_number: string;
    verification?: { status?: string } | null;
  }>;
}

export function createClerkWebhookHandler(deps: {
  webhookSecret: string | undefined;
  upsertUser: (input: {
    clerkUserId: string;
    name: string;
    loginPhone: string | null;
    eventAt: Date;
  }) => Promise<void>;
  deactivateUser: (clerkUserId: string, eventAt: Date) => Promise<void>;
}) {
  return async function POST(request: Request) {
    if (!deps.webhookSecret) {
      return NextResponse.json(
        { error: "CLERK_WEBHOOK_SECRET is not configured" },
        { status: 500 }
      );
    }

    const svixId = request.headers.get("svix-id");
    const svixTimestamp = request.headers.get("svix-timestamp");
    const svixSignature = request.headers.get("svix-signature");

    if (!svixId || !svixTimestamp || !svixSignature) {
      return NextResponse.json({ error: "Missing Svix headers" }, { status: 400 });
    }

    const rawBody = await request.text();
    let event: { type: string; data?: ClerkWebhookUserData };

    try {
      const wh = new Webhook(deps.webhookSecret);
      const verified = wh.verify(rawBody, {
        "svix-id": svixId,
        "svix-timestamp": svixTimestamp,
        "svix-signature": svixSignature,
      }) as unknown;
      event = (verified ?? JSON.parse(rawBody)) as {
        type: string;
        data?: ClerkWebhookUserData;
      };
    } catch {
      return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
    }

    const data = event.data;
    if (!data?.id) {
      return NextResponse.json(
        { error: "Webhook payload missing data.id" },
        { status: 400 }
      );
    }

    const parsedSec = Number(svixTimestamp);
    const eventAt =
      typeof data.updated_at === "number" && data.updated_at > 0
        ? new Date(data.updated_at)
        : Number.isFinite(parsedSec) && parsedSec > 0
          ? new Date(parsedSec * 1000)
          : new Date();

    try {
      if (event.type === "user.created" || event.type === "user.updated") {
        const name = [data.first_name, data.last_name]
          .filter(Boolean)
          .join(" ")
          .trim();
        const primary =
          data.phone_numbers?.find((p) => p.id === data.primary_phone_number_id) ??
          data.phone_numbers?.[0];

        let loginPhone: string | null = null;
        if (primary && primary.verification?.status === "verified") {
          try {
            loginPhone = normalizeIndianPhone(primary.phone_number);
          } catch {
            loginPhone = null;
          }
        }

        await deps.upsertUser({
          clerkUserId: data.id,
          name: name || "Saheli Member",
          loginPhone,
          eventAt,
        });
      } else if (event.type === "user.deleted") {
        await deps.deactivateUser(data.id, eventAt);
      }
    } catch (err) {
      return toStructuredErrorResponse(err, "Webhook processing failed");
    }

    return NextResponse.json({ received: true }, { status: 200 });
  };
}
