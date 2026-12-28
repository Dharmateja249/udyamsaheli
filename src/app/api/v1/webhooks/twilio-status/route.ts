import { createPrismaTwilioWebhookDeps } from "@/lib/orders-service";
import { createTwilioStatusWebhookHandler } from "./handler";

export async function POST(request: Request) {
  return createTwilioStatusWebhookHandler(createPrismaTwilioWebhookDeps())(
    request
  );
}
