import { NextResponse } from "next/server";
import { completeOrder, type CompleteOrderDeps } from "@/lib/orders-service";
import { toOrderErrorResponse } from "../../handler";

export function createOrderCompleteHandler(deps: CompleteOrderDeps) {
  return {
    async POST(_request: Request, orderId: string) {
      try {
        const result = await completeOrder(deps, orderId);
        return NextResponse.json(result, { status: 200 });
      } catch (err) {
        return toOrderErrorResponse(err);
      }
    },
  };
}
