import { NextResponse } from "next/server";
import {
  blockCustomer,
  listBlockedCustomers,
  type BlockCustomerDeps,
  type ListBlockedCustomersDeps,
} from "@/lib/orders-service";
import { jsonNoStore, toOrderErrorResponse } from "@/app/api/v1/orders/handler";

export function createBlockedCustomersHandler(deps: {
  list: ListBlockedCustomersDeps;
  block: BlockCustomerDeps;
}) {
  return {
    async GET() {
      try {
        const result = await listBlockedCustomers(deps.list);
        return jsonNoStore(result, 200);
      } catch (err) {
        return toOrderErrorResponse(err, { noStore: true });
      }
    },

    async POST(request: Request) {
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

        const result = await blockCustomer(deps.block, rawJson);
        return NextResponse.json(result, { status: 201 });
      } catch (err) {
        return toOrderErrorResponse(err);
      }
    },
  };
}
