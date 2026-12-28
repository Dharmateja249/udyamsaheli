import { NextResponse } from "next/server";
import { runInternalSweep, type InternalSweepDeps } from "@/lib/orders-service";
import { toOrderErrorResponse } from "@/app/api/v1/orders/handler";

export function createInternalSweepHandler(deps: InternalSweepDeps) {
  return async function POST(request: Request) {
    try {
      const authorizationHeader = request.headers.get("authorization");
      const result = await runInternalSweep(deps, authorizationHeader);
      return NextResponse.json(result, { status: 200 });
    } catch (err) {
      return toOrderErrorResponse(err);
    }
  };
}
