import { NextResponse } from "next/server";
import { acceptOrder, type AcceptOrderDeps } from "@/lib/orders-service";
import { toOrderErrorResponse } from "../../handler";

export function createOrderAcceptHandler(deps: AcceptOrderDeps) {
  return {
    async POST(_request: Request, orderId: string) {
      try {
        const result = await acceptOrder(deps, orderId);
        return NextResponse.json(result, { status: 200 });
      } catch (err) {
        return toOrderErrorResponse(err);
      }
    },
  };
}
