import { NextResponse } from "next/server";
import { readyOrder, type ReadyOrderDeps } from "@/lib/orders-service";
import { toOrderErrorResponse } from "../../handler";

export function createOrderReadyHandler(deps: ReadyOrderDeps) {
  return {
    async POST(_request: Request, orderId: string) {
      try {
        const result = await readyOrder(deps, orderId);
        return NextResponse.json(result, { status: 200 });
      } catch (err) {
        return toOrderErrorResponse(err);
      }
    },
  };
}
