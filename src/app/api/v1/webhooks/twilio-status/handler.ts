import { NextResponse } from "next/server";
import {
  handleTwilioStatusWebhook,
  type TwilioWebhookDeps,
} from "@/lib/orders-service";
import { toOrderErrorResponse } from "@/app/api/v1/orders/handler";

export function parseFormUrlEncodedParams(
  rawBody: string
): Record<string, string> {
  const searchParams = new URLSearchParams(rawBody);
  const formParams = Object.create(null) as Record<string, string>;
  for (const [key, value] of searchParams.entries()) {
    formParams[key] = value;
  }
  return formParams;
}

export function createTwilioStatusWebhookHandler(deps: TwilioWebhookDeps) {
  return async function POST(request: Request) {
    try {
      const rawBody = await request.text();
      const formParams = parseFormUrlEncodedParams(rawBody);
      const headerSignature = request.headers.get("x-twilio-signature");

      const result = await handleTwilioStatusWebhook(deps, {
        headerSignature,
        formParams,
      });
      return NextResponse.json(result, { status: 200 });
    } catch (err) {
      return toOrderErrorResponse(err);
    }
  };
}
