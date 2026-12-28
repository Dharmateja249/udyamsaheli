import { NextResponse } from "next/server";
import { cancelOrder, type CancelOrderDeps } from "@/lib/orders-service";
import { toOrderErrorResponse } from "../../handler";

export function createOrderCancelHandler(deps: CancelOrderDeps) {
  return {
    async POST(request: Request, orderId: string) {
      try {
        const rawText = await request.text();
        let rawJson: unknown = {};
        if (rawText.trim().length > 0) {
          try {
            rawJson = JSON.parse(rawText);
          } catch {
            return NextResponse.json(
              { error: "Invalid JSON payload" },
              { status: 400 }
            );
          }
        }

        const result = await cancelOrder(deps, orderId, rawJson);
        return NextResponse.json(result, { status: 200 });
      } catch (err) {
        return toOrderErrorResponse(err);
      }
    },
  };
}
