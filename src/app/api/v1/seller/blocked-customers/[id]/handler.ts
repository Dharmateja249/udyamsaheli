import { NextResponse } from "next/server";
import {
  unblockCustomer,
  type UnblockCustomerDeps,
} from "@/lib/orders-service";
import { toOrderErrorResponse } from "@/app/api/v1/orders/handler";

export function createBlockedCustomerItemHandler(deps: UnblockCustomerDeps) {
  return {
    async DELETE(_request: Request, blockedCustomerId: string) {
      try {
        const result = await unblockCustomer(deps, blockedCustomerId);
        return NextResponse.json(result, { status: 200 });
      } catch (err) {
        return toOrderErrorResponse(err);
      }
    },
  };
}
