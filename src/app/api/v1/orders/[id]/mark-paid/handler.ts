import { NextResponse } from "next/server";
import { markOrderPaid, type MarkOrderPaidDeps } from "@/lib/orders-service";
import { toOrderErrorResponse } from "../../handler";

export function createOrderMarkPaidHandler(deps: MarkOrderPaidDeps) {
  return {
    async POST(request: Request, orderId: string) {
      try {
        let rawJson: unknown;
        try {
          rawJson = await request.json();
        } catch {
          return NextResponse.json(
            { error: "Invalid JSON payload" },
            { status: 400 }
          );
        }

        const result = await markOrderPaid(deps, orderId, rawJson);
        return NextResponse.json(result, { status: 200 });
      } catch (err) {
        return toOrderErrorResponse(err);
      }
    },
  };
}
